/**
 * Reliable, zero-config Desktop APP packager (`npm run desktop:pack` / `npm run desktop:dist`):
 *
 * Flags:
 *   --review       Isolated local review output, never publish or reuse a development workspace
 *   --dir          Build unpacked desktop directory only (fast, e.g. `release/win-unpacked/Heron.exe`)
 *   --prepackaged  Reuse existing `release/win-unpacked` when packaging installers
 *   --skip-build   Skip running `scripts/build-all.mjs` before packaging
 *
 * Built-in safeguards against common Electron/Windows packaging traps:
 * 1. Runs `build-all.mjs` first so `dist/server` and `dist/web` are never stale.
 * 2. Checks upfront whether `release/*.exe` files are locked by a running Heron tray instance.
 * 3. Normalizes helper `.exe` binaries in `node_modules` and normalizes `<repo>/release` to
 *    Windows Medium Mandatory Integrity (`(OI)(CI)M`) + strips `:Zone.Identifier` streams.
 *    Without this, repos opened inside AI IDE sandboxes stamp `Low Mandatory Level` onto `.exe`
 *    outputs — causing `Setup.exe` to fail writing `Uninstall Heron.exe` and `Heron.exe` /
 *    `Portable.exe` to exit silently (`0x80000003`).
 * 4. Disables auto-code-sign discovery when `CSC_LINK` is unset (avoids Windows non-admin symlink errors).
 * 5. Falls back to `UninstallerReader.exec` when `WineVmManager.exec` runs in a headless session,
 *    and deletes any truncated `<10MB` stub installer on failure.
 * 6. Verifies final binary sizes (`>= 30 MB`) AND executes a live smoke check on `Heron.exe`
 *    (`ELECTRON_RUN_AS_NODE=1`) to prove the packaged binary actually runs before exiting `0`.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { verifyHarness } from "./desktop-runtime.cjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "package.json"));
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

const args = new Set(process.argv.slice(2));
const dirOnly = args.has("--dir");
const usePrepackaged = args.has("--prepackaged");
const skipBuild = args.has("--skip-build");
const review = args.has("--review");
const releaseDir = review
  ? path.join(root, "release", "review-" + pkg.version + "-" + new Date().toISOString().slice(0, 10).replaceAll("-", ""))
  : path.join(root, "release");

function fail(message) {
  console.error(`\n[desktop-build] ❌ ${message}\n`);
  process.exit(1);
}

function normalizeWindowsDirectoryIntegrity(dirPath, recursive = false) {
  if (process.platform !== "win32" || !fs.existsSync(dirPath)) return;
  try {
    const icaclsArgs = [dirPath, "/setintegritylevel", "(OI)(CI)M"];
    if (recursive) icaclsArgs.push("/T");
    icaclsArgs.push("/C", "/Q");
    spawnSync("icacls", icaclsArgs, { stdio: "ignore", windowsHide: true });
  } catch {
    // best effort
  }
}

function normalizeWindowsExecutable(filePath) {
  if (process.platform !== "win32" || !fs.existsSync(filePath)) return;
  try {
    spawnSync("icacls", [filePath, "/setintegritylevel", "M", "/C", "/Q"], {
      stdio: "ignore",
      windowsHide: true,
    });
  } catch {
    // best effort
  }
  try {
    fs.unlinkSync(`${filePath}:Zone.Identifier`);
  } catch {
    // no ADS stream present
  }
}

function hasLowIntegrityLabel(filePath) {
  if (process.platform !== "win32" || !fs.existsSync(filePath)) return false;
  try {
    const res = spawnSync("icacls", [filePath], { encoding: "utf8", windowsHide: true });
    return /Low Mandatory Level/i.test(res.stdout || "");
  } catch {
    return false;
  }
}

function checkFileNotLocked(filePath, label) {
  if (!fs.existsSync(filePath)) return;
  try {
    const fd = fs.openSync(filePath, "r+");
    fs.closeSync(fd);
  } catch (err) {
    const code = err && typeof err === "object" ? err.code : "";
    if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
      fail(
        `检测到 ${label}（${filePath}）正在被运行中的进程占用。\n` +
          `请先在系统托盘右键退出正在运行的 Heron 桌面端（或关闭打开的安装包），然后再重新执行打包。`,
      );
    }
  }
}

// 1. Run full server + web build first unless explicitly skipped or using prepackaged dir
if (!skipBuild && !usePrepackaged) {
  const buildScript = path.join(root, "scripts", "build-all.mjs");
  const buildRes = spawnSync(process.execPath, [buildScript], { cwd: root, stdio: "inherit" });
  if (buildRes.status !== 0) {
    fail("前后端编译未通过，已中止桌面端打包。");
  }
}

// build-info.json. Only the local unpacked build (`--dir`, for testing on the
// maintainer's machine) records this checkout's `<repo>/workspace`, so it can
// share users with `npm run desktop`. Installers meant for distribution never
// carry a build-machine path: on users' machines the data root must be
// `%APPDATA%\Heron\workspace` and must never change between versions.
function buildInfo(includeDevWorkspace) {
  return {
    version: pkg.version,
    builtAt: new Date().toISOString(),
    ...(includeDevWorkspace ? { devWorkspaceRoot: path.join(root, "workspace") } : {}),
  };
}
// A failed cleanup must never produce an installer containing a developer path.
const packagedApp = path.join(releaseDir, "win-unpacked", "resources", "app");
const reuse = usePrepackaged && process.platform === "win32";
const infoRoot = reuse ? packagedApp : root;
const includeWorkspace = dirOnly && !review;
if (reuse) verifyHarness(packagedApp);
try {
  if (reuse && JSON.parse(fs.readFileSync(path.join(packagedApp, "package.json"), "utf8")).version !== pkg.version) {
    fail("复用目录的版本不匹配，请重新构建");
  }
  const file = path.join(infoRoot, "dist", "build-info.json");
  if ((skipBuild || reuse) && JSON.parse(fs.readFileSync(file, "utf8")).version !== pkg.version) {
    fail("构建产物版本不匹配，请重新构建");
  }
  fs.writeFileSync(file, JSON.stringify(buildInfo(includeWorkspace), null, 2) + "\n", "utf8");
} catch {
  fail("无法核对或更新打包元数据，已停止打包。请先完整构建。");
}

const unpackedWinExe = path.join(releaseDir, "win-unpacked", "Heron.exe");
const setupWinExe = path.join(releaseDir, `Heron-${pkg.version}-Setup.exe`);

if (process.platform === "win32") {
  // Ensure helper/runtime .exe directories inside node_modules run at Medium Integrity
  for (const rel of [
    path.join("node_modules", "electron", "dist"),
    path.join("node_modules", "electron-winstaller", "vendor"),
    path.join("node_modules", "@electron", "windows-sign", "vendor"),
    path.join("node_modules", "app-builder-bin"),
    path.join("node_modules", "7zip-bin"),
  ]) {
    const full = path.join(root, rel);
    if (fs.existsSync(full)) {
      normalizeWindowsDirectoryIntegrity(full, true);
    }
  }

  if (!usePrepackaged) checkFileNotLocked(unpackedWinExe, "免安装版 Heron.exe");
  if (!dirOnly) {
    checkFileNotLocked(setupWinExe, "安装向导包 Setup.exe");
  }
}

let builder;
try {
  builder = require("electron-builder");
} catch {
  fail("未找到 electron-builder 依赖，请先执行 npm install。");
}

// 2. Install pure-Node PE UninstallerReader fallback for headless Windows/CI shells
try {
  const { WineVmManager } = require("app-builder-lib/out/vm/WineVm");
  const { UninstallerReader } = require("app-builder-lib/out/targets/nsis/nsisUtil");
  const origExec = WineVmManager.prototype.exec;
  WineVmManager.prototype.exec = async function patchedExec(file, execArgs, options) {
    try {
      return await origExec.call(this, file, execArgs, options);
    } catch (err) {
      if (
        process.platform === "win32" &&
        Array.isArray(execArgs) &&
        execArgs.length === 0 &&
        String(file).endsWith(".exe")
      ) {
        const outDir = path.dirname(file);
        const uninstallerPath = path.join(outDir, `${path.basename(file, "exe")}__uninstaller.exe`);
        await UninstallerReader.exec(file, uninstallerPath);
        normalizeWindowsExecutable(uninstallerPath);
        return "";
      }
      throw err;
    }
  };
} catch {
  // Keep standard electron-builder flow if internal module layout changes in future major versions
}

// 3. Configure isolated temp directory and safe unsigned build defaults
const tmpDir = fs.mkdtempSync(path.join(root, ".tmp-pack-"));

process.env.TEMP = tmpDir;
process.env.TMP = tmpDir;
process.env.TMPDIR = tmpDir;
if (!process.env.CSC_LINK) {
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
}

function resolvePlatformTargets() {
  const arch = process.arch === "arm64" ? builder.Arch.arm64 : builder.Arch.x64;
  if (process.platform === "win32") {
    return builder.Platform.WINDOWS.createTarget(dirOnly ? ["dir"] : ["nsis"], arch);
  }
  if (process.platform === "darwin") {
    return builder.Platform.MAC.createTarget(dirOnly ? ["dir"] : ["dmg", "zip"], arch);
  }
  return builder.Platform.LINUX.createTarget(dirOnly ? ["dir"] : ["AppImage", "tar.gz"], arch);
}

const prepackagedDir = reuse ? path.join(releaseDir, "win-unpacked") : undefined;

const MIN_VALID_BINARY_BYTES = 30 * 1024 * 1024; // 30 MB minimum sanity check (catches 239KB stub files)

try {
  console.log(
    `\n[desktop-build] ▶ 开始打包 Heron v${pkg.version} 桌面端（平台：${process.platform}/${process.arch}，模式：${dirOnly ? "免安装目录 --dir" : "完整安装包"}）...`,
  );
  await builder.build({
    projectDir: root,
    ...(review ? { publish: "never" } : {}),
    config: {
      extends: path.join(root, "electron-builder.yml"),
      ...(review ? { directories: { output: path.relative(root, releaseDir) } } : {}),
      afterPack({ appOutDir, electronPlatformName, packager }) {
        const resources = electronPlatformName === "darwin"
          ? path.join(appOutDir, packager.appInfo.productFilename + ".app", "Contents", "Resources")
          : path.join(appOutDir, "resources");
        verifyHarness(path.join(resources, "app"));
      },
    },
    targets: resolvePlatformTargets(),
    ...(prepackagedDir ? { prepackaged: prepackagedDir } : {}),
  });

  // 4. Normalize Windows integrity labels across `release/`, verify sizes, and run live smoke check
  const produced = [];
  if (process.platform === "win32") {
    normalizeWindowsDirectoryIntegrity(releaseDir, true);
    for (const exe of [unpackedWinExe, setupWinExe]) {
      normalizeWindowsExecutable(exe);
    }

    if (fs.existsSync(unpackedWinExe)) {
      const sz = fs.statSync(unpackedWinExe).size;
      if (sz < MIN_VALID_BINARY_BYTES) {
        throw new Error(`免安装版产物大小异常（${sz} bytes）：${unpackedWinExe}`);
      }
      if (hasLowIntegrityLabel(unpackedWinExe)) {
        throw new Error(
          `检测到 ${unpackedWinExe} 仍带有 Windows Low Mandatory Level 低完整性标签（当前终端可能处于受限沙箱），直接双击将无法启动。\n` +
            `请打开系统自带的普通 PowerShell / 终端，在项目根目录执行 npm run desktop:pack 或 icacls release /setintegritylevel "(OI)(CI)M" /T。`,
        );
      }
      const smoke = spawnSync(
        unpackedWinExe,
        ["-e", "if (!process.versions.electron) process.exit(2); console.log('SMOKE_OK', process.versions.electron);"],
        {
          cwd: path.dirname(unpackedWinExe),
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          encoding: "utf8",
          timeout: 15_000,
          windowsHide: true,
        },
      );
      if (smoke.status !== 0 || !(smoke.stdout || "").includes("SMOKE_OK")) {
        throw new Error(
          `Heron.exe 可执行性自检未通过（退出码 ${smoke.status ?? "unknown"}）：${(smoke.stderr || smoke.stdout || "").trim()}`,
        );
      }

      // Live packaged backend boot & /api/health gate: ensures every production
      // runtime module in `resources/app/dist/server/index.js` resolves cleanly
      // from the packaged `resources/app/node_modules` tree before shipping Setup.exe!
      const unpackedRoot = path.dirname(unpackedWinExe);
      const packedServerEntry = path.join(unpackedRoot, "resources", "app", "dist", "server", "index.js");
      if (!fs.existsSync(packedServerEntry)) {
        throw new Error(`打包目录缺失服务端入口文件：${packedServerEntry}`);
      }
      const freePort = await new Promise((resolve, reject) => {
        const probe = http.createServer();
        probe.on("error", reject);
        probe.listen(0, "127.0.0.1", () => {
          const p = probe.address().port;
          probe.close(() => resolve(p));
        });
      });
      const smokeWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "heron-pack-smoke-"));
      let serverOut = "";
      const srv = spawn(unpackedWinExe, ["--require", path.join(root, "scripts", "desktop-runtime.cjs"), packedServerEntry], {
        cwd: path.join(unpackedRoot, "resources", "app"),
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          HERON_PACK_SMOKE: "1",
          NODE_PATH: "",
          NODE_OPTIONS: "",
          PORT: String(freePort),
          HERON_WORKSPACE_ROOT: path.join(smokeWorkspace, "ws"),
          HERON_LEGACY_DATA_DIR: path.join(smokeWorkspace, "legacy"),
          AUTO_BACKUP: "0",
          HERON_UPDATE_FEED_URL: "http://127.0.0.1:1/disabled",
          DOTENV_CONFIG_PATH: path.join(smokeWorkspace, "empty.env"),
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      srv.stdout.on("data", (d) => {
        serverOut += d.toString();
      });
      srv.stderr.on("data", (d) => {
        serverOut += d.toString();
      });
      try {
        let healthy = false;
        const deadline = Date.now() + 25_000;
        while (Date.now() < deadline) {
          if (srv.exitCode !== null) {
            throw new Error(
              `打包后台服务进程提前终止（exit=${srv.exitCode}）：\n${serverOut.slice(-1800)}`,
            );
          }
          try {
            const res = await fetch(`http://127.0.0.1:${freePort}/api/health`);
            if (res.ok) {
              const body = await res.json();
              if (body?.ok && body.version === pkg.version && body.degraded === false && body.users?.loaded === 0) {
                healthy = true;
                break;
              }
            }
          } catch {
            // wait for listen
          }
          await new Promise((r) => setTimeout(r, 300));
        }
        if (!healthy) {
          throw new Error(`打包后台服务在 25s 内未通过 /api/health 自检：\n${serverOut.slice(-1800)}`);
        }
        console.log(`[desktop-build] ✔ 打包产物后台服务真实拉起与 /api/health 健康自检通过 (port=${freePort})`);
      } finally {
        try {
          srv.kill();
        } catch {
          // ignore
        }
        await new Promise((r) => setTimeout(r, 350));
        try {
          fs.rmSync(smokeWorkspace, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }

      produced.push({ label: "免安装目录直开版 (秒开)", file: unpackedWinExe, bytes: sz });
    }

    if (!dirOnly) {
      for (const [label, targetPath] of [
        ["标准安装向导版 (推荐)", setupWinExe],
      ]) {
        if (!fs.existsSync(targetPath)) {
          throw new Error(`未找到预期安装包产物：${targetPath}`);
        }
        const sz = fs.statSync(targetPath).size;
        if (sz < MIN_VALID_BINARY_BYTES) {
          fs.rmSync(targetPath, { force: true });
          throw new Error(`安装包体积异常偏小（仅 ${Math.round(sz / 1024)} KB），已清除残缺文件：${targetPath}`);
        }
        if (hasLowIntegrityLabel(targetPath)) {
          throw new Error(
            `检测到安装包 ${targetPath} 仍带有 Windows Low Mandatory Level 低完整性标签，双击安装将无法写入安装目录。\n` +
              `请打开系统自带的普通 PowerShell / 终端重新执行 npm run desktop:dist。`,
          );
        }
        produced.push({ label, file: targetPath, bytes: sz });
      }
    }
  } else if (fs.existsSync(releaseDir)) {
    for (const name of fs.readdirSync(releaseDir)) {
      const full = path.join(releaseDir, name);
      const st = fs.statSync(full);
      if (st.isFile() && /\.(dmg|zip|AppImage|gz|deb|rpm)$/i.test(name)) {
        produced.push({ label: "桌面端发行包", file: full, bytes: st.size });
      }
    }
  }

  console.log("\n[desktop-build] ✔ 桌面端 APP 打包、完整性标签修正与可执行自检全部通过：");
  for (const item of produced) {
    const mb = (item.bytes / (1024 * 1024)).toFixed(1);
    console.log(`  - ${item.label}: ${item.file} (${mb} MB)`);
  }
  console.log("");
} catch (err) {
  // Never leave a truncated <10MB Setup.exe stub behind in release/
  if (!dirOnly && fs.existsSync(setupWinExe)) {
    try {
      if (fs.statSync(setupWinExe).size < 10 * 1024 * 1024) {
        fs.rmSync(setupWinExe, { force: true });
      }
    } catch {
      // ignore
    }
  }
  fail(err instanceof Error ? err.message : String(err));
} finally {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // non-fatal cleanup
  }
}
