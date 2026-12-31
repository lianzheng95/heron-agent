import { writePrivateJson } from "./private-json.js";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { log } from "./logger.js";

/**
 * Per-user directory layout.
 *
 * Every user owns exactly one folder `<workspace-root>/<username>/` that holds
 * ALL of their information, so a user can be backed up, moved or deleted by
 * copying one directory:
 *
 * ```
 * <workspace-root>/
 *   .heron/                  global: active-profile.json, .heron.lock
 *   .trash/                  deleted users (recoverable)
 *   <username>/
 *     README.md              auto-generated description of this layout
 *     .heron/                system data: alwayson.db, config.json, account.json,
 *                            backups/, traces/, evolution/, custom-plugins/
 *     files/                 default working directory for the agent
 *     conversations/         every conversation as Markdown (one file per session)
 *     tasks/                 every task result as Markdown (tasks/YYYY-MM-DD/<id>.md)
 *     checkpoints/           task progress checkpoints for resume-after-disconnect
 *     memory/                USER.md profile, monitor PROGRESS.md, operation journal
 *     journal/               personal activity journal (Feishu docs, workspace, Git)
 *     exports/               daily/weekly briefing archives
 *     workbench-files/       workbench deliverables
 *     pet/                   companion pet avatar
 * ```
 */
export const SYSTEM_DIR = ".heron";
export const TRASH_DIR = ".trash";

export const USER_SUBDIRS = [
  "files",
  "conversations",
  "tasks",
  "checkpoints",
  "memory",
  "journal",
  "exports",
  "workbench-files",
  "pet",
] as const;

/** Names that can never be usernames because they collide with root-level folders. */
export const RESERVED_ROOT_NAMES = new Set(["users", "trash", "heron"]);

/** Files/dirs that used to live directly in a user dir and now belong in `.heron/`. */
const SYSTEM_ENTRIES = new Set([
  "alwayson.db",
  "alwayson.db-wal",
  "alwayson.db-shm",
  "config.json",
  "account.json",
  "backups",
  "traces",
  "evolution",
  "custom-plugins",
]);

export function systemDirOf(userDir: string): string {
  return path.join(userDir, SYSTEM_DIR);
}

export function userFilesDir(userDir: string): string {
  const dir = path.join(userDir, "files");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function globalStateDir(root: string): string {
  const dir = path.join(root, SYSTEM_DIR);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const README = (username: string) => `# ${username} · Heron 用户目录

这个文件夹保存了用户「${username}」在 Heron 中的**全部信息**。备份、迁移或删除这个用户，只需要复制 / 移动这一个文件夹。

| 目录 | 内容 |
|---|---|
| \`.heron/\` | 系统数据：SQLite 数据库 \`alwayson.db\`（对话、任务、事件、操作记录的权威存储）、\`config.json\`（模型与密钥配置）、\`account.json\`、数据库备份 \`backups/\`、任务运行轨迹 \`traces/\`、自进化数据 \`evolution/\`、自定义插件 \`custom-plugins/\` |
| \`files/\` | 默认工作区：Agent 读写的文件默认放在这里 |
| \`conversations/\` | 对话历史落盘：每段对话一个 Markdown 文件，按消息实时追加 |
| \`tasks/\` | 任务执行结果落盘：\`tasks/YYYY-MM-DD/<任务ID>.md\` |
| \`checkpoints/\` | 任务进度断点：后台任务每完成一步记录一次，断电/断连/重启后从断点继续 |
| \`memory/\` | 用户画像 \`USER.md\`、关注任务进度 \`monitor/*/PROGRESS.md\`、用户操作溯源日志 \`journal/YYYY-MM-DD.md\` |
| \`journal/\` | 个人工作足迹（飞书文档、工作区文件、Git 提交）\`YYYY-MM-DD.md\` |
| \`exports/\` | 日报 / 周报归档 |
| \`workbench-files/\` | 工作台交付物（Markdown / Word / Excel / PPT / 网页） |
| \`pet/\` | 陪伴桌宠自定义形象 |

> 请在退出 Heron 后再手动移动或修改这些文件；\`.heron/\` 内的数据库由 Heron 独占读写。
`;

/** Create the standard sub-folders and the README for a user directory. */
export function ensureUserLayout(userDir: string): void {
  fs.mkdirSync(systemDirOf(userDir), { recursive: true, mode: 0o700 });
  for (const sub of USER_SUBDIRS) fs.mkdirSync(path.join(userDir, sub), { recursive: true, mode: 0o700 });
  const readme = path.join(userDir, "README.md");
  if (!fs.existsSync(readme)) {
    try {
      fs.writeFileSync(readme, README(path.basename(userDir)), "utf8");
    } catch {
      // non-fatal
    }
  }
}

// ------------------------------------------------------------ disk mirrors

function safeName(raw: string): string {
  return raw.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "item";
}

function localDayOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function localTimeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

/** Append one chat message to `conversations/<sessionId>.md`. Best effort. */
export function mirrorChatMessage(
  userDir: string,
  input: { sessionId: string; sessionTitle?: string; role: string; text: string; createdAt: string; tools?: string[] },
): void {
  try {
    const dir = path.join(userDir, "conversations");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${safeName(input.sessionId)}.md`);
    if (!fs.existsSync(file)) {
      fs.writeFileSync(
        file,
        `# ${input.sessionTitle || "对话"}\n\n- 会话 ID：\`${input.sessionId}\`\n- 创建时间：${localTimeOf(input.createdAt)}\n\n---\n\n`,
        "utf8",
      );
    }
    const who = input.role === "user" ? "🧑 用户" : input.role === "assistant" ? "🪶 Heron" : input.role;
    const toolLine = input.tools?.length ? `\n\n> 调用工具：${input.tools.join("、")}` : "";
    fs.appendFileSync(file, `### ${who} · ${localTimeOf(input.createdAt)}\n\n${input.text.trim()}${toolLine}\n\n`, "utf8");
  } catch (error) {
    log.warn("chat_mirror_failed", { error: error instanceof Error ? error.message : String(error) });
  }
}

/** Write one finished task result to `tasks/YYYY-MM-DD/<taskId>.md`. Best effort. */
export function mirrorTaskResult(
  userDir: string,
  task: {
    id: string;
    title: string;
    status: string;
    summary?: string;
    error?: string;
    cancelReason?: string;
    sourceName?: string;
    url?: string;
    monitorName?: string;
    instruction?: string;
    createdAt?: string;
    finishedAt?: string;
  },
): string | undefined {
  try {
    const at = task.finishedAt || new Date().toISOString();
    const dir = path.join(userDir, "tasks", localDayOf(at));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${safeName(task.id)}.md`);
    const lines = [
      `# ${task.title}`,
      "",
      `- 状态：${task.status}`,
      task.monitorName ? `- 所属任务：${task.monitorName}` : "",
      task.sourceName ? `- 来源：${task.sourceName}` : "",
      task.url ? `- 链接：${task.url}` : "",
      task.createdAt ? `- 创建：${localTimeOf(task.createdAt)}` : "",
      `- 完成：${localTimeOf(at)}`,
      `- 任务 ID：\`${task.id}\``,
      "",
      task.instruction ? `## 指令\n\n${task.instruction.trim()}\n` : "",
      "## 结果",
      "",
      (task.summary || task.error || task.cancelReason || "（无输出）").trim(),
      "",
    ].filter((line) => line !== "");
    fs.writeFileSync(file, `${lines.join("\n")}\n`, "utf8");
    return file;
  } catch (error) {
    log.warn("task_mirror_failed", { error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

// --------------------------------------------------------------- migration

function moveEntry(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (fs.existsSync(to)) {
    // Never overwrite: merge directories, keep existing files.
    if (fs.statSync(from).isDirectory() && fs.statSync(to).isDirectory()) {
      for (const name of fs.readdirSync(from)) moveEntry(path.join(from, name), path.join(to, name));
      fs.rmSync(from, { recursive: true, force: true });
    }
    return;
  }
  try {
    fs.renameSync(from, to);
  } catch {
    fs.cpSync(from, to, { recursive: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Rewrite absolute paths stored by older versions. The old global default
 * workspace (`<repo>/workspace`) is now the root that contains EVERY user, so a
 * session still bound to it would expose other users' folders. Those bindings
 * are cleared and fall back to the user's own `files/`.
 */
function rewriteLegacyPaths(userDir: string, staleRoots: string[]): void {
  const stale = new Set(staleRoots.map(normalizeForCompare));
  const isStale = (value: unknown) =>
    typeof value === "string" && value.trim() !== "" && stale.has(normalizeForCompare(value));

  const dbPath = path.join(systemDirOf(userDir), "alwayson.db");
  if (fs.existsSync(dbPath)) {
    const db = new DatabaseSync(dbPath);
    try {
      for (const table of ["chat_sessions", "monitors", "schedules", "workbenches", "tasks"]) {
        try {
          const rows = db.prepare(`SELECT rowid AS rid, workspace_dir AS dir FROM ${table} WHERE workspace_dir IS NOT NULL`).all() as Array<{
            rid: number;
            dir: string;
          }>;
          const update = db.prepare(`UPDATE ${table} SET workspace_dir = NULL WHERE rowid = ?`);
          for (const row of rows) if (isStale(row.dir)) update.run(row.rid);
        } catch {
          // table/column may not exist in very old schemas
        }
      }
      try {
        db.exec("UPDATE runs SET trace_path = '.heron/' || trace_path WHERE trace_path LIKE 'traces/%'");
      } catch {
        // ignore
      }
      try {
        const row = db.prepare("SELECT value FROM settings WHERE key = 'defaultWorkspaceDir'").get() as { value?: string } | undefined;
        if (row && isStale(row.value)) db.prepare("UPDATE settings SET value = '' WHERE key = 'defaultWorkspaceDir'").run();
        const recent = db.prepare("SELECT value FROM settings WHERE key = 'recentWorkspaces'").get() as { value?: string } | undefined;
        if (recent?.value) {
          const list = (JSON.parse(recent.value) as unknown[]).filter((item) => !isStale(item));
          db.prepare("UPDATE settings SET value = ? WHERE key = 'recentWorkspaces'").run(JSON.stringify(list));
        }
      } catch {
        // ignore
      }
    } finally {
      db.close();
    }
  }

  const configPath = path.join(systemDirOf(userDir), "config.json");
  if (fs.existsSync(configPath)) {
    try {
      const config = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
      let changed = false;
      if (isStale(config.defaultWorkspaceDir)) {
        delete config.defaultWorkspaceDir;
        changed = true;
      }
      if (Array.isArray(config.recentWorkspaces)) {
        const next = config.recentWorkspaces.filter((item) => !isStale(item));
        if (next.length !== config.recentWorkspaces.length) {
          config.recentWorkspaces = next;
          changed = true;
        }
      }
      if (changed) writePrivateJson(configPath, config);
    } catch {
      // ignore broken config
    }
  }
}

/** Move a v0.9 flat user directory (db/config at top level) into the v0.10 layout in place. */
export function upgradeFlatUserDir(userDir: string, staleRoots: string[] = []): boolean {
  const sys = systemDirOf(userDir);
  const hasFlatDb = fs.existsSync(path.join(userDir, "alwayson.db"));
  if (!hasFlatDb || fs.existsSync(path.join(sys, "alwayson.db"))) return false;
  fs.mkdirSync(sys, { recursive: true, mode: 0o700 });
  for (const name of fs.readdirSync(userDir)) {
    const from = path.join(userDir, name);
    if (SYSTEM_ENTRIES.has(name)) moveEntry(from, path.join(sys, name));
    else if (name === "pet-avatar.png") moveEntry(from, path.join(userDir, "pet", "avatar.png"));
  }
  rewriteLegacyPaths(userDir, staleRoots);
  ensureUserLayout(userDir);
  return true;
}

function lockHeldByLiveProcess(dir: string): boolean {
  const lock = path.join(dir, ".heron.lock");
  try {
    if (!fs.existsSync(lock)) return false;
    const raw = JSON.parse(fs.readFileSync(lock, "utf8")) as { pid?: number };
    if (!raw.pid || raw.pid === process.pid) return false;
    process.kill(raw.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export interface MigrationReport {
  migrated: string[];
  skipped: Array<{ name: string; reason: string }>;
}

/**
 * One-time migration from the v0.9 layout `<legacy>/users/<name>/` into
 * `<root>/<name>/`. Runs before any Store is opened. A legacy data dir still
 * locked by a running old Heron is left untouched.
 */
export function migrateLegacyUsers(root: string, legacyDataDirs: string[]): MigrationReport {
  const report: MigrationReport = { migrated: [], skipped: [] };
  const staleRoots = [root, path.resolve(process.cwd(), "workspace")];
  for (const legacy of legacyDataDirs) {
    const usersDir = path.join(legacy, "users");
    if (!fs.existsSync(usersDir) || normalizeForCompare(usersDir) === normalizeForCompare(root)) continue;
    if (lockHeldByLiveProcess(legacy)) {
      report.skipped.push({ name: legacy, reason: "旧版 Heron 仍在运行，请退出后重启以完成迁移" });
      continue;
    }
    for (const entry of fs.readdirSync(usersDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const from = path.join(usersDir, entry.name);
      const to = path.join(root, entry.name);
      if (fs.existsSync(path.join(to, SYSTEM_DIR, "alwayson.db")) || fs.existsSync(path.join(to, "alwayson.db"))) {
        report.skipped.push({ name: entry.name, reason: "目标目录已存在同名用户" });
        continue;
      }
      try {
        moveEntry(from, to);
        upgradeFlatUserDir(to, staleRoots);
        report.migrated.push(entry.name);
      } catch (error) {
        report.skipped.push({ name: entry.name, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    // Carry the last active user over, then drop the emptied legacy users dir.
    try {
      const active = path.join(legacy, "active-profile.json");
      const target = path.join(globalStateDir(root), "active-profile.json");
      if (fs.existsSync(active) && !fs.existsSync(target)) fs.copyFileSync(active, target);
      if (fs.readdirSync(usersDir).length === 0) fs.rmSync(usersDir, { recursive: true, force: true });
    } catch {
      // non-fatal
    }
  }
  if (report.migrated.length || report.skipped.length) log.info("legacy_users_migration", { root, ...report });
  return report;
}

/** Move a user directory into `<root>/.trash/<name>-<timestamp>/`. */
export function moveUserToTrash(root: string, userDir: string): string {
  const trash = path.join(root, TRASH_DIR);
  fs.mkdirSync(trash, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = path.join(trash, `${path.basename(userDir)}-${stamp}`);
  moveEntry(userDir, target);
  return target;
}
