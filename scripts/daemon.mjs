/**
 * Heron supervisor: keeps the local server alive.
 *
 *   npm run daemon            # foreground supervisor (Ctrl+C stops both)
 *
 * The server runs as a child process. A crash is restarted with backoff; a
 * clean exit or a stop signal shuts the supervisor down. Logs go to
 * logs/daemon.log, and the supervisor pid is written to logs/daemon.pid.
 */
import "dotenv/config";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const entry = path.join(root, "dist", "server", "index.js");
const supervisorEntry = path.join(root, "dist", "server", "supervisor.js");
if (!fs.existsSync(entry) || !fs.existsSync(supervisorEntry)) {
  console.error("dist/server 不存在，请先运行 npm run build");
  process.exit(1);
}
const { decideRestart } = await import("../dist/server/supervisor.js");

const port = Number(process.env.PORT || 8787);
const dataDir = process.env.DATA_DIR || path.join(root, "data");
const logsDir = path.join(root, "logs");
fs.mkdirSync(logsDir, { recursive: true });
const logFile = path.join(logsDir, "daemon.log");
const pidFile = path.join(logsDir, "daemon.pid");
const stopFile = path.join(logsDir, "daemon.stop");

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  fs.appendFileSync(logFile, `${line}\n`);
  console.log(line);
}

fs.writeFileSync(pidFile, String(process.pid));
log(`supervisor pid=${process.pid} port=${port} data=${dataDir}`);

let child;
let stopping = false;
let attempt = 0;
let startedAt = 0;

function start() {
  startedAt = Date.now();
  child = spawn(process.execPath, [entry], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      ALWAYSON_SUPERVISOR_PID: String(process.pid),
    },
    stdio: "inherit",
  });
  log(`server started pid=${child.pid}`);

  child.on("exit", (code, signal) => {
    const ranMs = Date.now() - startedAt;
    const decision = decideRestart({ code, signal, stopping, attempt, ranMs });
    log(
      `server exited code=${code} signal=${signal ?? "-"} ran=${Math.round(ranMs / 1000)}s -> ${decision.reason} restart=${decision.restart} delay=${decision.delayMs}ms`,
    );
    if (decision.restart) {
      attempt = decision.nextAttempt;
      setTimeout(start, decision.delayMs);
      return;
    }
    shutdown(stopping ? 0 : code ?? 1);
  });
}

function shutdown(code) {
  try {
    fs.rmSync(pidFile, { force: true });
  } catch {
    // best effort
  }
  process.exit(code);
}

function stop(signal) {
  if (stopping) return;
  stopping = true;
  log(`received ${signal}, stopping server`);
  if (child && child.exitCode === null) {
    child.kill();
    setTimeout(() => {
      if (child && child.exitCode === null) child.kill("SIGKILL");
      shutdown(0);
    }, 5_000).unref();
  } else {
    shutdown(0);
  }
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => stop(signal));
}

// A stop request file works on Windows too, where a signal cannot be delivered
// to another process' handler. `npm run daemon:stop` writes it.
setInterval(() => {
  if (!fs.existsSync(stopFile)) return;
  fs.rmSync(stopFile, { force: true });
  stop("stop_file");
}, 1_000).unref();

start();
