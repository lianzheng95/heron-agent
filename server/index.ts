import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { nowIso } from "./store.js";
import { VERSION } from "./runtime.js";
import { errorHandler, notFound, originGuard, requestContext } from "./http.js";
import { log } from "./logger.js";
import { UserRegistry, decodeUsernameHeader } from "./users.js";

const rawPort = Number(process.env.PORT ?? 8787);
const PORT = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 8787;

/** Every user gets an isolated Store + Runtime under <DATA_DIR>/users/<username>/. */
const users = new UserRegistry();
const loadedUsers = users.loadExisting();

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(requestContext);
app.use(originGuard);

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
    users: { loaded: users.list().length, failed },
  });
});

// ------------------------------------------------------------------- auth
// Login is registration: a valid, unused name creates its directory; an
// existing one is mounted as-is. No password, local only.

app.post("/api/auth/login", (req, res) => {
  const raw = (req.body as { username?: unknown } | undefined)?.username;
  try {
    const result = users.login(raw);
    if (!result.ok) return fail(res, 400, "bad_username", result.error);
    log.info("auth_login", { username: result.username, created: result.created });
    res.json({ ok: true, username: result.username, created: result.created });
  } catch (error) {
    fail(res, 500, "login_failed", error instanceof Error ? error.message : String(error));
  }
});

app.get("/api/auth/me", (req, res) => {
  const check = decodeUsernameHeader(req.get("x-user"));
  if (!check.ok) return fail(res, 401, "auth_required", check.error);
  const instance = users.find(check.username);
  if (!instance) return fail(res, 401, "unknown_user", "用户不存在，请重新登录");
  res.json({ ok: true, username: instance.username });
});

app.post("/api/auth/logout", (_req, res) => {
  // Stateless identity: the browser just drops localStorage. Kept as an endpoint
  // so the UI has one obvious place to call.
  res.json({ ok: true });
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

  const header = req.get("x-user");
  let instance;
  if (header) {
    const check = decodeUsernameHeader(header);
    if (!check.ok) {
      fail(res, 400, "bad_user", check.error);
      return;
    }
    instance = users.find(check.username);
    if (!instance) {
      fail(res, 401, "unknown_user", "用户不存在，请重新登录");
      return;
    }
  } else if (process.env.ALLOW_ANONYMOUS === "1") {
    // Test-only escape hatch: legacy e2e tests call /api without a user header.
    // Production never sets this, so anonymous requests are rejected above.
    instance = users.anonymous();
  } else {
    fail(res, 401, "auth_required", "请先登录");
    return;
  }
  instance.app(req, res, next);
});

// ------------------------------------------------------------- static files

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
    usersRoot: users.usersRoot,
    users: loadedUsers,
  });
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] ${signal}`);
  const forceExit = setTimeout(() => process.exit(1), 5_000);
  forceExit.unref?.();
  try {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await users.shutdownAsync();
  } finally {
    clearTimeout(forceExit);
    process.exit(0);
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void shutdown(signal));
}
