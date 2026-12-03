import fs from "node:fs";
import path from "node:path";
import type { Router } from "express";
import { Store } from "./store.js";
import { Runtime } from "./runtime.js";
import { ensureMemoryFiles } from "./memory.js";
import { buildUserApp } from "./user-app.js";
import { log } from "./logger.js";

/**
 * Local, password-less identities.
 *
 * A username is the only credential, so it doubles as the data directory name.
 * Validation is therefore both a product rule (Chinese / letters / digits / _-)
 * and a security boundary: nothing that could escape `data/users/` is accepted.
 */
export const USERNAME_MAX_LENGTH = 32;
const USERNAME_PATTERN = /^[\p{L}\p{N}_-]+$/u;
/** Windows reserves these device names; a directory with one of them cannot be created. */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export type UsernameResult = { ok: true; username: string } | { ok: false; error: string };

/** Validate and normalise a raw username. Path traversal is structurally impossible. */
export function validateUsername(raw: unknown): UsernameResult {
  if (typeof raw !== "string") return { ok: false, error: "用户名必须是字符串" };
  const username = raw.trim().normalize("NFC");
  if (!username) return { ok: false, error: "请输入用户名" };
  if ([...username].length > USERNAME_MAX_LENGTH) {
    return { ok: false, error: `用户名最多 ${USERNAME_MAX_LENGTH} 个字符` };
  }
  if (!USERNAME_PATTERN.test(username)) {
    return { ok: false, error: "用户名只能包含中文、字母、数字、下划线和短横线" };
  }
  // Defense in depth: the regex already excludes separators, but reject any name
  // that would resolve outside the users root if it ever reached path.join.
  const resolved = path.resolve(username);
  if (path.basename(resolved) !== username || resolved === path.parse(resolved).root) {
    return { ok: false, error: "用户名不合法" };
  }
  if (username === "." || username === ".." || WINDOWS_RESERVED.test(username)) {
    return { ok: false, error: "该用户名不可用" };
  }
  return { ok: true, username };
}

/** The browser sends `x-user: encodeURIComponent(username)` so Chinese names survive headers. */
export function decodeUsernameHeader(raw: string | undefined): UsernameResult {
  if (raw === undefined || raw === "") return { ok: false, error: "缺少 x-user 请求头" };
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return { ok: false, error: "x-user 请求头编码无效" };
  }
  return validateUsername(decoded);
}

export interface UserInstance {
  /** Canonical directory name. */
  username: string;
  dir: string;
  store: Store;
  runtime: Runtime;
  app: Router;
}

export type LoginResult =
  | { ok: true; username: string; created: boolean; instance: UserInstance }
  | { ok: false; error: string };

/**
 * Owns every per-user Store + Runtime. Instances are created lazily (first
 * login) and rehydrated for directories found at startup, so restarting the
 * server never loses a user.
 */
export class UserRegistry {
  readonly baseDir: string;
  readonly usersRoot: string;
  private readonly instances = new Map<string, UserInstance>();
  /** lowercased username → canonical username (Windows file names are case-insensitive). */
  private readonly canonical = new Map<string, string>();
  private anonymousInstance?: UserInstance;
  /** User directories that exist but could not be opened at boot. */
  private loadFailures: string[] = [];

  constructor(baseDir = process.env.DATA_DIR || path.resolve(process.cwd(), "data")) {
    this.baseDir = baseDir;
    this.usersRoot = path.join(baseDir, "users");
    fs.mkdirSync(this.usersRoot, { recursive: true });
  }

  /** Boot: initialise every valid user directory that already exists. */
  loadExisting(): string[] {
    const loaded: string[] = [];
    this.loadFailures = [];
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.usersRoot, { withFileTypes: true });
    } catch (error) {
      log.error("users_scan_failed", { root: this.usersRoot, error: error instanceof Error ? error.message : String(error) });
      return loaded;
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (!entry.isDirectory()) continue;
      const check = validateUsername(entry.name);
      if (!check.ok) {
        log.warn("user_dir_skipped", { name: entry.name, error: check.error });
        continue;
      }
      if (this.canonical.has(check.username.toLowerCase())) {
        log.warn("user_dir_duplicate_case", { name: entry.name });
        continue;
      }
      try {
        this.instantiate(check.username);
        loaded.push(check.username);
      } catch (error) {
        this.loadFailures.push(check.username);
        log.error("user_load_failed", {
          name: entry.name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    log.info("users_loaded", { root: this.usersRoot, users: loaded, failed: this.loadFailures });
    return loaded;
  }

  failures(): string[] {
    return [...this.loadFailures];
  }

  list(): string[] {
    return [...this.instances.keys()];
  }

  find(username: string): UserInstance | undefined {
    const key = username.trim().normalize("NFC").toLowerCase();
    const name = this.canonical.get(key);
    return name ? this.instances.get(name) : undefined;
  }

  /** Login = register-if-missing. Existing directories are mounted as-is. */
  login(raw: unknown): LoginResult {
    const check = validateUsername(raw);
    if (!check.ok) return { ok: false, error: check.error };
    const wanted = check.username;
    const existingName = this.canonical.get(wanted.toLowerCase());
    if (existingName) {
      const instance = this.instances.get(existingName);
      if (instance) return { ok: true, username: instance.username, created: false, instance };
    }
    // The directory may exist on disk without being mounted yet (e.g. created
    // externally); adopt it instead of overwriting data.
    const dir = path.join(this.usersRoot, wanted);
    const created = !fs.existsSync(dir);
    const instance = this.instantiate(wanted);
    return { ok: true, username: instance.username, created, instance };
  }

  /** Test-only anonymous fallback: every request without x-user maps to `local`. */
  anonymous(): UserInstance {
    if (this.anonymousInstance) return this.anonymousInstance;
    const result = this.login("local");
    if (!result.ok) throw new Error(`anonymous fallback failed: ${result.error}`);
    this.anonymousInstance = result.instance;
    return result.instance;
  }

  /** Webhooks carry no x-user header, so the source owner decides the instance. */
  findSourceOwner(sourceId: string): UserInstance | undefined {
    if (!sourceId) return undefined;
    for (const instance of this.instances.values()) {
      if (instance.store.getSource(sourceId)) return instance;
    }
    return undefined;
  }

  shutdown(): void {
    for (const instance of this.instances.values()) {
      try {
        void instance.runtime.stop();
        instance.store.close();
      } catch (error) {
        log.warn("user_shutdown_failed", {
          username: instance.username,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    this.instances.clear();
    this.canonical.clear();
    this.anonymousInstance = undefined;
  }

  /** Gracefully await every user's Runtime.stop() before closing SQLite databases. */
  async shutdownAsync(): Promise<void> {
    const entries = [...this.instances.values()];
    this.instances.clear();
    this.canonical.clear();
    this.anonymousInstance = undefined;
    for (const instance of entries) {
      try {
        await instance.runtime.stop();
      } catch (error) {
        log.warn("user_runtime_stop_failed", {
          username: instance.username,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      try {
        instance.store.close();
      } catch (error) {
        log.warn("user_store_close_failed", {
          username: instance.username,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private instantiate(username: string): UserInstance {
    const dir = path.resolve(this.usersRoot, username);
    if (path.dirname(dir) !== path.resolve(this.usersRoot)) {
      throw new Error(`user directory escapes users root: ${username}`);
    }
    fs.mkdirSync(dir, { recursive: true });
    // A user directory with config/memory but no database means the DB was
    // deleted or moved. Creating a fresh empty DB would silently hide the data
    // loss, so refuse to mount it and let the operator restore a backup first.
    const dbPath = path.join(dir, "alwayson.db");
    const configPath = path.join(dir, "config.json");
    const memoryDir = path.join(dir, "memory");
    const hasMemory = fs.existsSync(memoryDir) && fs.readdirSync(memoryDir).length > 0;
    if (!fs.existsSync(dbPath) && (fs.existsSync(configPath) || hasMemory)) {
      throw new Error("用户数据库缺失（检测到已有的配置/记忆）。请从备份恢复 alwayson.db 后再登录。");
    }
    let store: Store;
    try {
      store = new Store(dir);
    } catch (error) {
      log.error("user_db_open_failed", {
        username,
        error: error instanceof Error ? error.message : String(error),
      });
      throw new Error("用户数据库无法打开（可能已损坏或磁盘只读）。请从备份恢复 alwayson.db 后重试。");
    }
    try {
      if (process.env.DEMO_MODE === "1") store.updateSettings({ demoMode: true });
      ensureMemoryFiles(store);
      const runtime = new Runtime(store);
      runtime.start();
      const app = buildUserApp(store, runtime);
      const instance: UserInstance = { username, dir, store, runtime, app };
      this.instances.set(username, instance);
      this.canonical.set(username.toLowerCase(), username);
      this.loadFailures = this.loadFailures.filter((name) => name.toLowerCase() !== username.toLowerCase());
      log.info("user_ready", { username, dir });
      return instance;
    } catch (error) {
      try {
        store.close();
      } catch {
        // ignore close error on rollback
      }
      throw error;
    }
  }
}
