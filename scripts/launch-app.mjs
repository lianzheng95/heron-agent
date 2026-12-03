#!/usr/bin/env node
/**
 * Cross-platform launcher for the Electron desktop shell.
 *
 * Some environments (including Electron-based tooling) export
 * ELECTRON_RUN_AS_NODE=1. Passing that through would start Electron as a plain
 * Node process instead of the GUI app, so the launcher always strips it before
 * spawning the real binary.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const electronPath = require("electron");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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
