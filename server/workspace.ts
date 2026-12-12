import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Resolve Heron's default workspace directory.
 *
 * By design, ordinary chats that are not bound to a specific automation task
 * use `<heron-root>/workspace` as their default workspace. When Heron is
 * installed into a read-only system location (such as Program Files), it
 * gracefully falls back to `<fallbackBaseDir>/workspace`.
 */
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

/**
 * Resolve the Heron workspace ROOT: the folder that contains one sub-folder per
 * user (`<root>/<username>/`) plus global state in `<root>/.heron/`.
 *
 * Order: `HERON_WORKSPACE_ROOT` → `DATA_DIR` (set by the desktop shell and tests)
 * → `<cwd>/workspace`. Falls back to `~/.heron/workspace` when not writable.
 */
export function heronWorkspaceRoot(): string {
  const configured = process.env.HERON_WORKSPACE_ROOT?.trim() || process.env.DATA_DIR?.trim();
  const preferred = configured ? path.resolve(configured) : path.resolve(process.cwd(), "workspace");
  try {
    fs.mkdirSync(preferred, { recursive: true });
    fs.accessSync(preferred, fs.constants.R_OK | fs.constants.W_OK);
    return safeRealpath(preferred);
  } catch {
    const fallback = path.join(os.homedir(), ".heron", "workspace");
    fs.mkdirSync(fallback, { recursive: true });
    return safeRealpath(fallback);
  }
}

export function defaultWorkspaceRoot(fallbackBaseDir?: string): string {
  const envOverride = process.env.HERON_WORKSPACE_DIR?.trim();
  const preferred = envOverride
    ? path.resolve(envOverride)
    : path.resolve(process.cwd(), "workspace");

  try {
    fs.mkdirSync(preferred, { recursive: true });
    fs.accessSync(preferred, fs.constants.R_OK | fs.constants.W_OK);
    return safeRealpath(preferred);
  } catch {
    const base = fallbackBaseDir || path.join(os.homedir(), ".heron");
    const fallback = path.resolve(base, "workspace");
    fs.mkdirSync(fallback, { recursive: true });
    return safeRealpath(fallback);
  }
}

export interface ValidatedWorkspace {
  ok: true;
  path: string;
  name: string;
  writable: boolean;
}

export type WorkspaceValidationResult = ValidatedWorkspace | { ok: false; error: string };

/** Validate and canonicalize a local workspace directory selected by the user. */
export function validateWorkspaceDir(rawPath: unknown, createIfMissing = false): WorkspaceValidationResult {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    return { ok: false, error: "请输入工作区文件夹路径" };
  }
  const trimmed = rawPath.trim().replace(/^["']|["']$/g, "");
  if (trimmed.includes("\0")) {
    return { ok: false, error: "工作区路径包含非法字符" };
  }
  const expanded = trimmed.startsWith("~")
    ? path.join(os.homedir(), trimmed.slice(1))
    : trimmed;
  const resolved = path.resolve(expanded);

  try {
    if (!fs.existsSync(resolved)) {
      if (!createIfMissing) {
        return { ok: false, error: `目录不存在：${resolved}` };
      }
      fs.mkdirSync(resolved, { recursive: true });
    }
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      return { ok: false, error: `该路径不是文件夹：${resolved}` };
    }
    const real = safeRealpath(resolved);
    let writable = true;
    try {
      fs.accessSync(real, fs.constants.W_OK);
    } catch {
      writable = false;
    }
    const name = path.basename(real) || real;
    return { ok: true, path: real, name, writable };
  } catch (error) {
    return {
      ok: false,
      error: `无法访问目录：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export interface DirectoryBrowseResult {
  current: string;
  parent?: string;
  roots: Array<{ label: string; path: string }>;
  entries: Array<{ name: string; path: string }>;
}

const SKIP_BROWSE_NAMES = new Set([
  "$recycle.bin",
  "system volume information",
  "recovery",
  "perflogs",
]);

/** List local directories for the in-browser workspace picker modal. */
export function browseLocalDirectories(rawDir?: string, userDefaultDir?: string): DirectoryBrowseResult {
  const defaultRoot = userDefaultDir
    ? (fs.mkdirSync(userDefaultDir, { recursive: true }), safeRealpath(userDefaultDir))
    : defaultWorkspaceRoot();
  const home = os.homedir();

  const roots: Array<{ label: string; path: string }> = [
    { label: "我的默认工作区 (files)", path: defaultRoot },
  ];
  const commonDirs: Array<[string, string]> = [
    ["主目录", home],
    ["桌面", path.join(home, "Desktop")],
    ["文档", path.join(home, "Documents")],
    ["项目根目录", process.cwd()],
  ];
  for (const [label, candidate] of commonDirs) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        const real = safeRealpath(candidate);
        if (!roots.some((r) => r.path.toLowerCase() === real.toLowerCase())) {
          roots.push({ label, path: real });
        }
      }
    } catch {
      // ignore inaccessible shortcut
    }
  }

  if (process.platform === "win32") {
    for (let code = 67; code <= 90; code += 1) {
      const drive = `${String.fromCharCode(code)}:\\`;
      try {
        if (fs.existsSync(drive)) {
          roots.push({ label: `${String.fromCharCode(code)}: 盘`, path: drive });
        }
      } catch {
        // drive not ready
      }
    }
  }

  let current = defaultRoot;
  if (rawDir?.trim()) {
    const check = validateWorkspaceDir(rawDir);
    if (check.ok) current = check.path;
  }

  const parsed = path.parse(current);
  const parentCandidate = path.dirname(current);
  const parent = parentCandidate && parentCandidate !== current && current !== parsed.root ? parentCandidate : undefined;

  let entries: Array<{ name: string; path: string }> = [];
  try {
    entries = fs
      .readdirSync(current, { withFileTypes: true })
      .filter((entry) => {
        if (!entry.isDirectory()) return false;
        if (entry.name.startsWith(".")) return false;
        if (SKIP_BROWSE_NAMES.has(entry.name.toLowerCase())) return false;
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
      .slice(0, 120)
      .map((entry) => ({
        name: entry.name,
        path: path.join(current, entry.name),
      }));
  } catch {
    entries = [];
  }

  return { current, parent, roots, entries };
}

// ------------------------------------------------ Single-Instance Data Dir Lock

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    return code === "EPERM";
  }
}

/**
 * Guard `<DATA_DIR>` with a `.heron.lock` file so the background PowerShell
 * daemon and the Electron desktop shell never corrupt SQLite by opening the
 * same database concurrently on different ports.
 */
export function acquireDataDirLock(baseDir: string): {
  acquired: boolean;
  ownerPid?: number;
  lockPath: string;
  release: () => void;
} {
  fs.mkdirSync(baseDir, { recursive: true });
  const lockPath = path.join(baseDir, ".heron.lock");

  try {
    if (fs.existsSync(lockPath)) {
      const raw = JSON.parse(fs.readFileSync(lockPath, "utf8")) as { pid?: number };
      if (raw.pid && raw.pid !== process.pid && isPidAlive(raw.pid)) {
        return { acquired: false, ownerPid: raw.pid, lockPath, release: () => {} };
      }
      try {
        fs.rmSync(lockPath, { force: true });
      } catch {
        // best effort stale lock cleanup
      }
    }

    const payload = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }, null, 2);
    fs.writeFileSync(lockPath, `${payload}\n`, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "EEXIST") {
      try {
        const raw = JSON.parse(fs.readFileSync(lockPath, "utf8")) as { pid?: number };
        return { acquired: false, ownerPid: raw.pid, lockPath, release: () => {} };
      } catch {
        return { acquired: false, lockPath, release: () => {} };
      }
    }
    // Non-fatal on filesystems without wx semantics
  }

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      if (fs.existsSync(lockPath)) {
        const raw = JSON.parse(fs.readFileSync(lockPath, "utf8")) as { pid?: number };
        if (!raw.pid || raw.pid === process.pid) {
          fs.rmSync(lockPath, { force: true });
        }
      }
    } catch {
      // ignore on exit
    }
  };

  return { acquired: true, ownerPid: process.pid, lockPath, release };
}
