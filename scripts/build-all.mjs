/**
 * Cross-platform, self-contained production build (`npm run build`):
 * 1. Verifies Node.js >= 24 and installed dependencies.
 * 2. On Windows, normalizes `node_modules/@esbuild` if it inherited a `Low Mandatory Level`
 *    label from an AI IDE sandboxed workspace, and isolates TEMP/TMP inside `<repo>/.tmp-build-*`
 *    so Vite/esbuild never fails with `Access is denied`.
 * 3. Compiles backend TypeScript (`tsconfig.server.json`) and frontend Vite bundle
 *    (`web/vite.config.ts`) directly via Node without shell-specific `&&` syntax.
 * 4. Verifies output integrity (`dist/server/index.js` & `dist/web/index.html`).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function fail(message) {
  console.error(`\n[build] ❌ ${message}\n`);
  process.exit(1);
}

function normalizeWindowsDirIntegrity(dirPath, recursive = false) {
  if (process.platform !== "win32" || !fs.existsSync(dirPath)) return;
  try {
    const args = [dirPath, "/setintegritylevel", "(OI)(CI)M"];
    if (recursive) args.push("/T");
    args.push("/C", "/Q");
    spawnSync("icacls", args, { stdio: "ignore", windowsHide: true });
  } catch {
    // best effort
  }
}

const nodeMajor = Number(process.versions.node.split(".")[0]);
if (!Number.isFinite(nodeMajor) || nodeMajor < 24) {
  fail(`需要 Node.js >= 24（当前版本 ${process.versions.node}）。请升级 Node.js 后重试。`);
}

const tscBin = path.join(root, "node_modules", "typescript", "bin", "tsc");
const viteBin = path.join(root, "node_modules", "vite", "bin", "vite.js");
if (!fs.existsSync(tscBin) || !fs.existsSync(viteBin)) {
  fail("未检测到完整依赖（缺少 typescript 或 vite），请先执行 npm install。");
}

// Ensure native esbuild binary is not downgraded to Low Integrity on Windows workspaces
if (process.platform === "win32") {
  normalizeWindowsDirIntegrity(path.join(root, "node_modules", "@esbuild"), true);
}

const tmpDir = fs.mkdtempSync(path.join(root, ".tmp-build-"));
const dist = path.join(root, "dist");
const stagedServer = path.join(tmpDir, "server");

const buildEnv = {
  ...process.env,
  TEMP: tmpDir,
  TMP: tmpDir,
  TMPDIR: tmpDir,
};

function runNodeTool(label, scriptPath, args) {
  console.log(`[build] ▶ ${label}...`);
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: root,
    env: buildEnv,
    stdio: "inherit",
  });
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    throw new Error(`${label} 编译失败（退出码 ${res.status ?? 1}）`);
  }
}

try {
  runNodeTool("编译服务端 TypeScript (tsconfig.server.json)", tscBin, ["-p", "tsconfig.server.json", "--outDir", stagedServer]);
  // TypeScript leaves removed modules behind when emitting into an existing
  // directory. Only publish a fresh server tree after both builds succeed.
  if (fs.existsSync(dist) && fs.lstatSync(dist).isSymbolicLink()) throw new Error("dist 不能是链接目录");
  runNodeTool("构建前端 Web 资源 (web/vite.config.ts)", viteBin, ["build", "--config", "web/vite.config.ts"]);

  const serverOut = path.join(stagedServer, "index.js");
  const webOut = path.join(root, "dist", "web", "index.html");
  if (!fs.existsSync(serverOut) || fs.statSync(serverOut).size < 256) {
    throw new Error(`服务端构建产物缺失或异常：${serverOut}`);
  }
  if (!fs.existsSync(webOut) || fs.statSync(webOut).size < 128) {
    throw new Error(`前端构建产物缺失或异常：${webOut}`);
  }
  const target = path.join(dist, "server");
  const previous = path.join(tmpDir, "previous-server");
  if (fs.existsSync(target)) {
    if (fs.lstatSync(target).isSymbolicLink()) throw new Error("dist/server 不能是链接目录");
    fs.renameSync(target, previous);
  }
  try {
    fs.renameSync(stagedServer, target);
  } catch (error) {
    if (fs.existsSync(previous)) fs.renameSync(previous, target);
    throw error;
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  fs.writeFileSync(
    path.join(root, "dist", "build-info.json"),
    `${JSON.stringify({ version: pkg.version, builtAt: new Date().toISOString() }, null, 2)}\n`,
    "utf8",
  );
  console.log("[build] ✔ 前后端生产构建全部完成（dist/server & dist/web）。");
} catch (err) {
  console.error("[build] ❌", err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
} finally {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // non-fatal cleanup
  }
}
