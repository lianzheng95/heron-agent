const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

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

async function waitForHealth(baseUrl, { timeoutMs = 30_000, intervalMs = 250, isAlive = () => true } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (!isAlive()) throw new Error("服务进程已退出，健康检查中止");
    try {
      const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1_500) });
      if (response.ok) return await response.json();
    } catch (error) {
      lastError = error;
    }
    await delay(intervalMs);
  }
  throw new Error(`服务在 ${Math.round(timeoutMs / 1000)} 秒内没有就绪${lastError ? `：${lastError.message}` : ""}`);
}

/**
 * Spawn the existing Express server as a child Node process (Electron's bundled
 * Node supports `node:sqlite`), wait until `/api/health` answers, and return a
 * handle that can stop it again.
 */
async function startServer({ entry, port, dataDir, logDir, cwd, env = {}, onOutput = () => {}, onExit = () => {} }) {
  if (!fs.existsSync(entry)) {
    throw new Error(`服务端入口不存在：${entry}\n请先运行 npm run build。`);
  }
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, "server.log");
  const logStream = fs.createWriteStream(logFile, { flags: "a" });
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

  const forward = (chunk) => {
    logStream.write(chunk);
    onOutput(String(chunk));
  };
  child.stdout.on("data", forward);
  child.stderr.on("data", forward);

  let exited = false;
  child.once("exit", (code, signal) => {
    exited = true;
    logStream.write(`\n===== server exited code=${code} signal=${signal ?? "-"} =====\n`);
    logStream.end();
    onExit({ code, signal });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl, { isAlive: () => !exited });
  } catch (error) {
    if (!exited) {
      try {
        child.kill();
      } catch {
        // best effort
      }
    }
    throw new Error(`${error.message}\n服务端日志：${logFile}`);
  }

  return {
    baseUrl,
    port,
    logFile,
    child,
    stop() {
      return new Promise((resolve) => {
        if (!child || exited || child.exitCode !== null) {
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
}

module.exports = { delay, findFreePort, isPortFree, startServer, waitForHealth };
