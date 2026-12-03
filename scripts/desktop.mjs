/**
 * Desktop launcher: opens Heron in a dedicated app window (no tabs, its own
 * taskbar icon and profile) and optionally starts the tray icon.
 *
 *   npm run desktop            # ensure server is up, open the app window
 *   npm run desktop -- --tray  # also show the tray icon
 *   npm run desktop -- --dry-run
 */
import "dotenv/config";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildLaunchPlan, findBrowser } from "../dist/server/desktop-launch.js";

const root = process.cwd();
const port = Number(process.env.PORT || 8787);
const url = `http://127.0.0.1:${port}`;
const dryRun = process.argv.includes("--dry-run");
const withTray = process.argv.includes("--tray");
const profileDir = path.join(root, ".desktop-profile");

async function healthy() {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

async function ensureServer() {
  if (await healthy()) return "already_running";
  if (dryRun) return "would_start";
  const entry = path.join(root, "dist", "server", "index.js");
  if (!fs.existsSync(entry)) throw new Error("dist/server/index.js 不存在，请先运行 npm run build");
  const child = spawn(process.execPath, [entry], {
    cwd: root,
    detached: true,
    stdio: "ignore",
    env: { ...process.env, PORT: String(port), DATA_DIR: process.env.DATA_DIR || path.join(root, "data") },
  });
  child.unref();
  for (let attempt = 0; attempt < 60; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (await healthy()) return "started";
  }
  throw new Error("服务器没有在 15 秒内就绪");
}

const browser = findBrowser();
if (!browser) {
  console.error("没有找到 Chrome / Edge。设置 CHROME_PATH 指向浏览器可执行文件后重试。");
  process.exit(1);
}
const plan = buildLaunchPlan(url, profileDir, browser);

try {
  const serverState = await ensureServer();
  if (dryRun) {
    console.log(JSON.stringify({ serverState, executable: plan.executable, args: plan.args }, null, 2));
    process.exit(0);
  }
  fs.mkdirSync(profileDir, { recursive: true });
  const app = spawn(plan.executable, plan.args, { detached: true, stdio: "ignore" });
  app.unref();
  console.log(`Heron 已在独立窗口打开：${url}`);
  if (withTray) {
    const tray = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(root, "scripts", "tray.ps1"), "-Port", String(port)], {
      detached: true,
      stdio: "ignore",
    });
    tray.unref();
    console.log("托盘图标已启动。");
  }
  process.exit(0);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
