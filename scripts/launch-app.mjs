#!/usr/bin/env node
/**
 * Cross-platform launcher for the Electron desktop shell (`npm run desktop`).
 *
 * 1. Strips `ELECTRON_RUN_AS_NODE` so Electron launches as a GUI app rather than plain Node.
 * 2. On Windows, if `node_modules/electron/dist` inherited a `Low Mandatory Level` label from
 *    an AI IDE workspace sandbox or downloaded zip, normalizes it to Medium Integrity (`(OI)(CI)M`)
 *    so Chromium's browser process does not hit `0x80000003` (`STATUS_BREAKPOINT`) on startup.
 */
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const electronPath = require("electron");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (process.platform === "win32") {
  try {
    const check = spawnSync("icacls", [electronPath], { encoding: "utf8", windowsHide: true });
    if (/Low Mandatory Level/i.test(check.stdout || "")) {
      const electronDist = path.dirname(electronPath);
      spawnSync("icacls", [electronDist, "/setintegritylevel", "(OI)(CI)M", "/T", "/C", "/Q"], {
        stdio: "ignore",
        windowsHide: true,
      });
    }
  } catch {
    // best effort
  }
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, [root, ...process.argv.slice(2)], {
  cwd: root,
  env,
  stdio: "inherit",
  windowsHide: false,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
child.on("error", (error) => {
  console.error(`无法启动 Electron：${error.message}`);
  process.exit(1);
});
