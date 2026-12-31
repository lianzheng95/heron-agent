const { createInterface } = require("node:readline");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

// Server-side structured diagnostics already use a metadata allowlist.
// Keep stdout and stderr lines separate. SDK chatter, stack traces and free-
// form console messages can contain filenames, messages or credentials.
function diagnosticLine(line) {
  // Keep a stable startup reason without recording module names, paths or stacks.
  if (/^Error \[(?:ERR_MODULE_NOT_FOUND|ERR_PACKAGE_PATH_NOT_EXPORTED|ERR_PACKAGE_IMPORT_NOT_DEFINED)\]:/.test(line) ||
      /^\s*code: ['"]MODULE_NOT_FOUND['"],?\s*$/.test(line)) {
    return "[startup] missing_runtime_dependency";
  }
  if (/^\[shutdown\] (ipc|SIGTERM|SIGINT)$/.test(line)) return line;
  if (line.startsWith("{")) {
    try {
      const event = JSON.parse(line);
      if (/^(?:debug|info|warn|error)$/.test(event.level) && typeof event.ts === "string" &&
          /^[a-z_]+$/.test(event.message)) {
        const fields = { ts: event.ts, level: event.level, message: event.message };
        for (const key of ["bytes", "count", "ms", "status", "users", "failed", "ownerPid", "textChars", "httpStatus"]) {
          if (Number.isFinite(event[key])) fields[key] = event[key];
        }
        if (/^[\da-f-]{12}$/.test(event.id)) fields.id = event.id;
        if (/^[A-Z]{3,10}$/.test(event.method)) fields.method = event.method;
        if (/^\/api\/[a-zA-Z0-9:/_.-]+$/.test(event.route)) fields.route = event.route;
        return JSON.stringify(fields);
      }
    } catch { /* suppress unstructured output */ }
  }
  const tag = /^\[([a-z-]{1,24})\]/.exec(line)?.[1];
  if (!tag) return "";
  const status = /\bHTTP (\d{3})\b/.exec(line)?.[1];
  return "[" + tag + "]" + (status ? " HTTP " + status : "");
}

/** True when the port can be bound on the loopback interface. */
function isPortFree(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => server.close(() => resolve(true)));
    server.listen({ port, host, exclusive: true });
  });
}

/**
 * Prefer the well-known 8787 so the desktop app and browser mode agree on URLs;
 * fall back to an ephemeral port when another Heron (or another app) owns it.
 */
async function findFreePort(preferred = 8787) {
  if (Number.isInteger(preferred) && preferred > 0 && (await isPortFree(preferred))) {
    return preferred;
  }
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.once("listening", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
    server.listen({ port: 0, host: "127.0.0.1", exclusive: true });
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(baseUrl, { timeoutMs = 30_000, intervalMs = 250, isAlive = () => true, signal } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    if (!isAlive()) throw new Error("服务进程已退出，健康检查中止");
    try {
      const timeout=AbortSignal.timeout(1_500);
      const response = await fetch(`${baseUrl}/api/health`, { signal: signal?AbortSignal.any([signal,timeout]):timeout });
      if (response.ok) return await response.json();
    } catch (error) {
      lastError = error;
    }
    signal?.throwIfAborted();
    await delay(intervalMs);
  }
  throw new Error(`服务在 ${Math.round(timeoutMs / 1000)} 秒内没有就绪${lastError ? `：${lastError.message}` : ""}`);
}

/**
 * Spawn the existing Express server as a child Node process (Electron's bundled
 * Node supports `node:sqlite`), wait until `/api/health` answers, and return a
 * handle that can stop it again.
 */
async function startServer({ entry, port, dataDir, logDir, cwd, env = {}, onOutput = () => {}, onExit = () => {}, signal }) {
  signal?.throwIfAborted();
  if (!fs.existsSync(entry)) {
    throw new Error(`服务端入口不存在：${entry}\n请先运行 npm run build。`);
  }
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
  const logFile = path.join(logDir, "server.log");
  const logStream = fs.createWriteStream(logFile, { flags: "a", mode: 0o600 });
  logStream.write(`\n===== ${new Date().toISOString()} starting Heron server on ${port} =====\n`);

  const child = spawn(process.execPath, [entry], {
    cwd,
    env: {
      ...process.env,
      ...env,
      ELECTRON_RUN_AS_NODE: "1",
      PORT: String(port),
      DATA_DIR: dataDir,
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true,
  });
  // A parent-side `disconnect` must not crash the shell if the child is gone.
  child.on("error", () => undefined);

  let missingDependency = false;
  for (const input of [child.stdout, child.stderr]) {
    createInterface({ input, crlfDelay: Infinity }).on("line", (line) => {
      const safe = diagnosticLine(line);
      if (!safe) return;
      if (input === child.stderr && safe === "[startup] missing_runtime_dependency") missingDependency = true;
      logStream.write(safe + "\n");
      onOutput(safe + "\n");
    });
  }

  let exited = false;
  child.once("exit", (code, signal) => {
    exited = true;
    logStream.write(`\n===== server exited code=${code} signal=${signal ?? "-"} =====\n`);
    onExit({ code, signal });
  });
  child.once("close", () => {
    exited = true;
    logStream.end();
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let stopping;
  const handle = {
    baseUrl,
    port,
    logFile,
    child,
    stop() {
      return stopping ??= new Promise((resolve) => {
        if (!child.pid || exited || child.exitCode !== null) {
          resolve();
          return;
        }
        // On Windows `child.kill()` is TerminateProcess: the server never runs
        // its shutdown path, so in-flight tasks are not handed back to the queue
        // and SQLite is not closed cleanly. Ask over IPC first; the server has
        // its own 5s force-exit, SIGKILL is the last resort.
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // best effort
          }
        }, 7_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          if (child.connected) child.send({ type: "heron:shutdown" });
          else child.kill();
        } catch {
          try {
            child.kill();
          } catch {
            clearTimeout(timer);
            resolve();
          }
        }
      });
    },
  };
  try {
    await waitForHealth(baseUrl, { signal, isAlive: () => !exited && child.exitCode === null });
    signal?.throwIfAborted();
    if (exited || child.exitCode !== null) throw new Error("服务在就绪前已退出");
    return handle;
  } catch (error) {
    // Do not race a replacement against the previous process's SQLite shutdown.
    await handle.stop();
    if (missingDependency) {
      const failure = new Error("Heron 缺少必要的运行组件或组件版本不匹配。请使用最新完整安装包修复，无需删除工作区。");
      failure.code = "HERON_RUNTIME_DEPENDENCY";
      throw failure;
    }
    throw new Error(`${error.message}\n服务端日志：${logFile}`);
  }
}

module.exports = { diagnosticLine, delay, findFreePort, isPortFree, startServer, waitForHealth };
