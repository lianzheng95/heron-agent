import "dotenv/config";
import { skydiveCommand } from "./skydive.js";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { nowIso } from "./store.js";
import { VERSION } from "./version.js";
import { JSON_LIMIT_MB, errorHandler, hostGuard, notFound, originGuard, requestContext } from "./http.js";
import { log } from "./logger.js";
import { UserRegistry, decodeUsernameHeader } from "./users.js";
import { acquireDataDirLock, heronWorkspaceRoot } from "./workspace.js";
import { globalStateDir, migrateLegacyUsers } from "./user-layout.js";
import { closeOfficeDb } from "./apps/db.js";
import { UpdateService } from "./updates.js";
import { notifyNow } from "./outbox.js";

const rawPort = Number(process.env.PORT ?? 8787);
const PORT = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 8787;

/**
 * Workspace root: `<root>/<username>/` holds everything about one user;
 * `<root>/.heron/` holds the process lock and the last active user.
 */
const workspaceRoot = heronWorkspaceRoot();
const dataLock =
  process.env.SKIP_DATA_LOCK === "1"
    ? { acquired: true, ownerPid: process.pid, lockPath: "", release: () => {} }
    : acquireDataDirLock(globalStateDir(workspaceRoot));
if (!dataLock.acquired) {
  log.error("data_dir_locked", {
    dataDir: workspaceRoot,
    ownerPid: dataLock.ownerPid,
    lockPath: dataLock.lockPath,
  });
  console.error(
    `[heron] 工作目录已被另一个运行中的 Heron 进程占用 (PID ${dataLock.ownerPid ?? "unknown"})，为保护 SQLite 数据已退出。`,
  );
  process.exit(1);
}

// One-time upgrade from the v0.9 layout (`<data>/users/<name>/`).
const legacyDataDirs = [
  process.env.HERON_LEGACY_DATA_DIR?.trim(),
  path.resolve(process.cwd(), "data"),
  workspaceRoot,
].filter((dir): dir is string => Boolean(dir));
const migration = migrateLegacyUsers(workspaceRoot, [...new Set(legacyDataDirs.map((dir) => path.resolve(dir)))]);

const users = new UserRegistry(workspaceRoot);
const loadedUsers = users.loadExisting();

/**
 * Update detection is app-wide, not per user. Notifications still land in each
 * profile's own outbox so every local account sees the same release notice.
 */
const updater = new UpdateService({
  stateFile: path.join(globalStateDir(workspaceRoot), "update-state.json"),
  feedUrl: process.env.HERON_UPDATE_FEED_URL,
  dailyAt: process.env.HERON_UPDATE_CHECK_AT,
  onUpdate: async (release, snapshot) => {
    const notes = release.notes.replace(/[#*_>`]/g, "").replace(/\s+/g, " ").trim().slice(0, 300);
    const body =
      `当前版本 ${snapshot.currentVersion}，最新版本 ${release.version}。\n` +
      `${notes ? `${notes}\n` : ""}` +
      "更新不会删除 workspace 里的对话、任务和文件；点左上角 Heron 菜单 → 检查更新即可查看说明并安装，安装前会自动备份数据。" +
      (snapshot.requiresManualInstall
        ? "\n该版本要求先升级到更新的基础版本，请从发布页下载完整安装包。"
        : "");
    for (const username of users.list()) {
      const instance = users.find(username);
      if (!instance) continue;
      try {
        notifyNow(instance.store, {
          title: `Heron ${release.version} 已发布`,
          body,
        });
        instance.runtime.events.emit("system_updated", {
          kind: "update_available",
          version: release.version,
          currentVersion: snapshot.currentVersion,
        });
      } catch (error) {
        log.warn("update_notify_failed", {
          username,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  },
});

const app = express();
app.disable("x-powered-by");
app.use(requestContext);
app.use(hostGuard);
app.use(originGuard);
app.use(express.json({ limit: `${JSON_LIMIT_MB}mb` }));

function fail(res: express.Response, status: number, code: string, error: string): void {
  res.status(status).json({ ok: false, code, error });
}

/** Liveness stays global: the login page must be able to probe the server. */
app.get("/api/health", (_req, res) => {
  const failed = users.failures();
  res.json({
    ok: true,
    version: VERSION,
    time: nowIso(),
    degraded: failed.length > 0,
    users: { loaded: users.list().length, failed: failed.map(() => "[unavailable]") },
  });
});

// ------------------------------------------------------------------- auth
// Local, password-less profiles. Each profile is one folder under the workspace root.

function headerUser(req: express.Request): string | undefined {
  return (
    req.get("x-user") ??
    ((req.path === "/api/stream" || req.path === "/api/pet/avatar/custom") && typeof req.query.user === "string"
      ? req.query.user
      : undefined)
  );
}

function profilesPayload(current?: string) {
  const primary = users.primary();
  const currentInstance = current ? users.find(current) : primary;
  return {
    current: currentInstance?.username ?? null,
    primary: primary?.username ?? null,
    needsRegistration: users.list().length === 0,
    profiles: users.listSummaries(),
    workspaceRoot,
    userDir: currentInstance?.dir ?? null,
    defaultWorkspace: currentInstance ? currentInstance.store.defaultFilesDir() : null,
    migration,
  };
}

/** Explicit registration (first launch or "新建用户"). */
app.post("/api/auth/register", (req, res) => {
  const raw = (req.body as { username?: unknown } | undefined)?.username;
  try {
    const result = users.register(raw);
    if (!result.ok) return fail(res, 400, "bad_username", result.error);
    users.setPrimary(result.username);
    log.info("auth_register", { username: result.username });
    res.json({ ok: true, username: result.username, created: true, ...profilesPayload(result.username) });
  } catch (error) {
    fail(res, 500, "register_failed", "注册失败，请检查工作区访问权限");
  }
});

app.post("/api/auth/login", (req, res) => {
  const raw = (req.body as { username?: unknown } | undefined)?.username;
  try {
    const result = users.login(raw, false);
    if (!result.ok) return fail(res, 400, "bad_username", result.error);
    users.setPrimary(result.username);
    res.json({ ok: true, username: result.username, created: false, profiles: users.list() });
  } catch (error) {
    fail(res, 500, "login_failed", "登录失败，请检查工作区访问权限");
  }
});

app.get("/api/auth/me", (req, res) => {
  const header = headerUser(req);
  let current: string | undefined;
  if (header) {
    const check = decodeUsernameHeader(header);
    if (check.ok && users.find(check.username)) current = users.find(check.username)!.username;
  }
  const payload = profilesPayload(current);
  res.json({ ok: true, username: payload.current, ...payload, profiles: users.list() });
});

app.get("/api/auth/profiles", (req, res) => {
  const header = headerUser(req);
  let current: string | undefined;
  if (header) {
    const check = decodeUsernameHeader(header);
    if (check.ok && users.find(check.username)) current = users.find(check.username)!.username;
  }
  res.json({ ok: true, ...profilesPayload(current) });
});

/** Switch to an existing user (it becomes the user opened on next launch). */
app.post("/api/auth/switch", (req, res) => {
  const raw = (req.body as { username?: unknown } | undefined)?.username;
  try {
    const result = users.login(raw, false);
    if (!result.ok) return fail(res, 400, "bad_username", result.error);
    users.setPrimary(result.username);
    res.json({ ok: true, username: result.username, created: false, ...profilesPayload(result.username) });
  } catch (error) {
    fail(res, 500, "switch_failed", "切换用户失败，请检查工作区访问权限");
  }
});

/** Delete a user: its whole folder is moved to `<root>/.trash/<name>-<time>/`. */
app.delete("/api/auth/profiles/:username", async (req, res) => {
  const check = decodeUsernameHeader(encodeURIComponent(req.params.username));
  if (!check.ok) return fail(res, 400, "bad_username", check.error);
  try {
    // Release the office-suite SQLite handle first: on Windows an open file
    // handle would make the user folder unmovable to `.trash/`.
    const instance = users.find(check.username);
    if (instance) closeOfficeDb(instance.store);
    const result = await users.remove(check.username);
    if (!result.ok) return fail(res, 400, "delete_failed", result.error);
    res.json({ ok: true, trashPath: result.trashPath, ...profilesPayload() });
  } catch (error) {
    fail(res, 500, "delete_failed", "删除用户失败，请检查工作区访问权限");
  }
});

app.post("/api/auth/logout", (_req, res) => {
  res.json({ ok: true, username: users.primary()?.username ?? null });
});

// ------------------------------------------------------------------ updates
// Global (not per-user): there is exactly one installed Heron binary, while the
// notification fan-out above reaches every local profile.

app.get("/api/updates", (_req, res) => {
  res.json({ ok: true, update: updater.getSnapshot() });
});

app.post("/api/updates/check", async (_req, res) => {
  try {
    const snapshot = await updater.check("manual");
    res.json({ ok: true, update: snapshot });
  } catch (error) {
    fail(res, 500, "update_check_failed", error instanceof Error ? error.message : String(error));
  }
});

/**
 * What an install would interrupt right now. The installer quits Heron; running
 * tasks are handed back to the queue and resume from their checkpoint on the
 * next start, but the user should know before clicking "install".
 */
app.get("/api/updates/preflight", (_req, res) => {
  let running = 0;
  let queued = 0;
  for (const username of users.list()) {
    const instance = users.find(username);
    if (!instance) continue;
    try {
      running += instance.store.db.count("tasks", "status = 'running'");
      queued += instance.store.db.count("tasks", "status = 'queued'");
    } catch {
      // a broken profile must not block the update
    }
  }
  res.json({ ok: true, running, queued, users: users.list().length });
});

/**
 * Pre-install safety net: a consistent backup of every profile before the user
 * runs an installer. Program files live outside the workspace, so the installer
 * itself never needs to touch task history.
 */
app.post("/api/updates/backup", (_req, res) => {
  const backups: Array<{ username: string; path: string; bytes: number }> = [];
  const failures: Array<{ username: string; error: string }> = [];
  for (const username of users.list()) {
    const instance = users.find(username);
    if (!instance) continue;
    try {
      const result = instance.store.backupTo(path.join(instance.store.systemDir, "backups"));
      instance.store.pruneBackups(path.join(instance.store.systemDir, "backups"), Number(process.env.BACKUP_KEEP || 7));
      backups.push({ username, ...result });
    } catch (error) {
      failures.push({ username, error: error instanceof Error ? error.message : String(error) });
    }
  }
  res.json({ ok: failures.length === 0, backups, failures });
});

// ------------------------------------------------------- per-user API dispatch

/**
 * Resolve the request to a user instance and hand the untouched request to that
 * user's router. `req.url` is preserved because the router is called directly
 * instead of being mounted, so every existing /api route keeps working.
 */
app.use((req, res, next) => {
  if (!req.path.startsWith("/api/")) {
    next();
    return;
  }
  if (req.path.startsWith("/api/auth/")) {
    next();
    return;
  }

  // Webhooks cannot carry x-user: find the owner of the source id across all
  // mounted instances and delegate to it.
  if (req.path.startsWith("/api/hooks/")) {
    const tail = req.path.slice("/api/hooks/".length);
    const rawSourceId = tail.split("/")[0] ?? "";
    let sourceId = rawSourceId;
    try {
      sourceId = decodeURIComponent(rawSourceId);
    } catch {
      fail(res, 400, "bad_source", "source id 编码无效");
      return;
    }
    const owner = users.findSourceOwner(sourceId);
    if (!owner) {
      res.status(404).json({ ok: false, error: "webhook source not found" });
      return;
    }
    owner.app(req, res, next);
    return;
  }

  const header = headerUser(req);
  let instance;
  if (header !== undefined) {
    const check = decodeUsernameHeader(header);
    if (!check.ok) {
      fail(res, 400, "bad_user", check.error);
      return;
    }
    instance = users.find(check.username);
    // An old tab or delayed task must never read or modify another profile.
    if (!instance) return fail(res, 409, "profile_unavailable", "所选用户不可用，请重新选择用户");
  } else if (process.env.ALLOW_ANONYMOUS === "1") {
    instance = users.anonymous();
  } else {
    instance = users.primary();
  }
  if (!instance) {
    fail(res, 409, "needs_registration", "还没有注册用户，请先完成首次配置");
    return;
  }
  instance.app(req, res, next);
});

// ------------------------------------------------------------- static files

const petAssetsDir = path.resolve(process.cwd(), "assets/pet");
if (fs.existsSync(petAssetsDir)) {
  app.use("/assets/pet", express.static(petAssetsDir, { maxAge: "1d" }));
}

const webDist = path.resolve(process.cwd(), "dist/web");
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist));
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api/")) {
      next();
      return;
    }
    res.sendFile(path.join(webDist, "index.html"));
  });
}

app.use(notFound);
app.use(errorHandler);

const server = app.listen(PORT, "127.0.0.1", () => {
  log.info("server_started", {
    version: VERSION,
    url: `http://127.0.0.1:${PORT}`,
    users: loadedUsers,
  });
  updater.start();
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] ${signal}`);
  const forceExit = setTimeout(() => {
    dataLock.release();
    process.exit(1);
  }, 5_000);
  forceExit.unref?.();
  try {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await users.shutdownAsync();
  } finally {
    updater.stop();
    dataLock.release();
    clearTimeout(forceExit);
    process.exit(0);
  }
}

process.on("exit", () => dataLock.release());

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void shutdown(signal));
}

// Desktop shell: Windows has no catchable SIGTERM, so the Electron main process
// asks for a clean stop over IPC (quit, restart for an upgrade). Losing the
// parent channel means the shell is gone: stop cleanly instead of lingering.
if (typeof process.send === "function") {
  process.on("message", (message: unknown) => {
    if (message && typeof message === "object" && (message as { type?: unknown }).type === "heron:shutdown") {
      void shutdown("ipc");
      return;
    }
    const cmd = message as {type?:string; id?:string; user?:string; body?:unknown};
    if (cmd?.type === "heron:skydive" && typeof cmd.id === "string" && process.connected) {
      const reply = {type:cmd.type,id:cmd.id};
      try {
        const owner = users.primary();
        if (!owner || owner.username !== cmd.user || shuttingDown) throw Error("当前用户已变更");
        const result = skydiveCommand(owner.store, cmd.body, new Date(), {
          current: () => !shuttingDown && users.primary() === owner,
          capped: (reserve) => owner.runtime.overDailyCap(new Date(), reserve),
        });
        process.send?.({...reply,result},()=>{});
      } catch (error) {
        process.send?.({...reply,error:error instanceof Error ? error.message : "活动请求失败"},()=>{});
      }
    }
  });
  process.on("disconnect", () => void shutdown("parent-disconnect"));
}
