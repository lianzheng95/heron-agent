import fs from "node:fs";
import path from "node:path";
import type { Store } from "./store.js";

/**
 * Local file access for the agent.
 *
 * A personal agent that cannot read the user's own notes is a web scraper with
 * extra steps. The root is a single directory per user (`<DATA_DIR>/files` or
 * `FILES_ROOT`), every access resolves through `realpath`, and the result must
 * stay inside that root — traversal, absolute paths and symlinks that point
 * outside are rejected before any read happens.
 */
export const FILE_MAX_BYTES = 256 * 1024;
const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".json",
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
  ".ts",
  ".js",
  ".py",
  ".sh",
  ".sql",
]);

export class FileAccessError extends Error {}

export function filesRoot(store: Store): string {
  const configured = process.env.FILES_ROOT?.trim();
  const root = configured ? path.resolve(configured) : path.join(store.dir, "files");
  fs.mkdirSync(root, { recursive: true });
  return fs.realpathSync(root);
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
    realRoot = fs.realpathSync(root);
  } catch {
    throw new FileAccessError("根目录不存在");
  }

  const candidate = path.resolve(realRoot, raw);
  let real: string;
  try {
    if (mustExist) {
      real = fs.realpathSync(candidate);
    } else {
      const parentReal = fs.realpathSync(path.dirname(candidate));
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
      real = exists ? fs.realpathSync(leafPath) : leafPath;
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
  const realRoot = fs.realpathSync(root);
  const stat = fs.statSync(target);
  if (!stat.isDirectory()) throw new FileAccessError("不是目录");
  const all = fs
    .readdirSync(target, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith("."))
    .filter((entry) => {
      // Never expose metadata (existence / size) of symlinks escaping root.
      try {
        const real = fs.realpathSync(path.join(target, entry.name));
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
  const realRoot = fs.realpathSync(root);
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw new FileAccessError("不是文件");
  const extension = path.extname(target).toLowerCase();
  if (!TEXT_EXTENSIONS.has(extension)) {
    throw new FileAccessError(`只支持文本文件（${[...TEXT_EXTENSIONS].join(", ")}）`);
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
