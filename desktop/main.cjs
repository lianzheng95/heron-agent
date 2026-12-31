const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  powerMonitor,
  net,
  screen,
  session,
  shell,
} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { delay, findFreePort, startServer } = require("./lib/server.cjs");
const { createBackendRecovery } = require("./lib/backend-recovery.cjs");
const { isAppPage, ownsPage, trustedSender, allowPermission, externalLink } = require("./lib/window-policy.cjs");
const { uniqueSavePath } = require("./lib/downloads.cjs");
const { MIN_WINDOW, loadWindowState, saveWindowState } = require("./lib/window-state.cjs");

const appRoot = path.resolve(__dirname, "..");
const isPackaged = app.isPackaged;
const isE2E = process.env.HERON_E2E === "1";
const startHidden = process.argv.includes("--hidden");
const APP_NAME = "Heron";

app.setName(APP_NAME);
app.setAppUserModelId("dev.heron.agent");

// Set userData/sessionData explicitly before Electron initialises Chromium.
// Some Windows sessions never resolve `app.whenReady()` with the implicit
// profile path; an explicit absolute path is deterministic and also gives tests
// (HERON_USER_DATA_DIR) an isolated profile without CLI flags.
const defaultUserData = isPackaged
  ? path.join(app.getPath("appData"), APP_NAME)
  : path.join(appRoot, ".desktop-profile", "profile");
const userDataDir = process.env.HERON_USER_DATA_DIR || defaultUserData;
try {
  fs.mkdirSync(userDataDir, { recursive: true });
} catch {
  // Electron will surface a clear error if the path is unusable.
}
app.setPath("userData", userDataDir);
app.setPath("sessionData", userDataDir);

const userData = app.getPath("userData");

/**
 * Workspace root = the folder holding one sub-folder per user (`<root>/<username>/`).
 *
 * - Source run: `<repo>/workspace`.
 * - Installed app: `%APPDATA%\Heron\workspace` (macOS/Linux: the app's userData).
 *   A local `npm run desktop:pack` build may instead use the checkout's
 *   `<repo>/workspace` (recorded as `devWorkspaceRoot` in dist/build-info.json);
 *   distributed installers never carry that field.
 *
 * Upgrades must never move a user's data, so the installed app pins the root it
 * resolved on first launch in `<userData>/data-root.json` and every later
 * version reuses it, no matter how that version was built. The installer's
 * program folder is never used: upgrades/uninstall wipe it.
 */
const dataRootPinFile = path.join(userData, "data-root.json");

function readPinnedWorkspaceRoot() {
  try {
    const raw = JSON.parse(fs.readFileSync(dataRootPinFile, "utf8"));
    return typeof raw.workspaceRoot === "string" && raw.workspaceRoot.trim() ? raw.workspaceRoot.trim() : "";
  } catch {
    return "";
  }
}

function pinWorkspaceRoot(root) {
  try {
    const temp = `${dataRootPinFile}.${process.pid}.tmp`;
    fs.writeFileSync(
      temp,
      `${JSON.stringify({ workspaceRoot: root, pinnedAt: new Date().toISOString(), pinnedBy: app.getVersion() }, null, 2)}\n`,
    );
    fs.renameSync(temp, dataRootPinFile);
  } catch {
    // Non-fatal: the same resolution runs again on the next launch.
  }
}

function usableDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveWorkspaceRoot() {
  if (process.env.HERON_WORKSPACE_ROOT) return process.env.HERON_WORKSPACE_ROOT;
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  if (!isPackaged) return path.join(appRoot, "workspace");

  const pinned = readPinnedWorkspaceRoot();
  if (pinned) {
    // Only reuse an existing folder: recreating a missing one (unplugged drive,
    // deleted checkout) would silently start an empty workspace there.
    if (fs.existsSync(pinned) && usableDir(pinned)) return pinned;
    console.warn(`[heron] pinned workspace root is unavailable: ${pinned}; using the default for this launch`);
  }

  let resolved = path.join(userData, "workspace");
  try {
    const info = JSON.parse(fs.readFileSync(path.join(appRoot, "dist", "build-info.json"), "utf8"));
    const dev = typeof info.devWorkspaceRoot === "string" ? info.devWorkspaceRoot : "";
    if (dev && fs.existsSync(path.dirname(dev)) && usableDir(dev)) resolved = dev;
  } catch {
    // no build-info: per-machine default
  }
  if (!pinned) pinWorkspaceRoot(resolved);
  return resolved;
}
const dataDir = resolveWorkspaceRoot();
/** v0.9 data location, migrated into the workspace root on first launch. */
const legacyDataDir = isPackaged ? path.join(userData, "data") : path.join(appRoot, "data");
const logDir = process.env.HERON_LOG_DIR || (isPackaged ? path.join(userData, "logs") : path.join(appRoot, "logs"));
const windowStateFile = process.env.HERON_WINDOW_STATE || path.join(userData, "window-state.json");
const petStateFile = path.join(userData, "pet-state.json");
const updatesDir = path.join(userData, "updates");
const iconPath = path.join(appRoot, "assets", "brand", "heron.ico");
/**
 * Per-size PNG frames emitted next to heron.ico by scripts/brand-build.py.
 *
 * `nativeImage.createFromPath()` on a multi-frame .ico keeps a single
 * representation (the 256 px frame), so a Windows tray icon built from the .ico
 * would downscale that drawing into an unreadable 16 px smudge. The build also
 * writes one PNG per ICO frame; the tray assembles them into a multi-resolution
 * NativeImage and falls back to the .ico when the PNGs are missing.
 */
const appIconFramePath = (size) => path.join(appRoot, "assets", "brand", `heron-app-${size}.png`);

function createTrayImage() {
  const image = nativeImage.createEmpty();
  for (const [size, scaleFactor] of [[16, 1], [24, 1.5], [32, 2], [48, 3]]) {
    const frame = nativeImage.createFromPath(appIconFramePath(size));
    if (frame.isEmpty()) continue;
    image.addRepresentation({ scaleFactor, dataURL: frame.toDataURL() });
  }
  if (!image.isEmpty()) return image;
  return nativeImage.createFromPath(iconPath);
}

let mainWindow = null;
let petWindow = null;
let tray = null;
let downloadsDir = null;
let quitting = false;
let backendStopped = false;
let closeHintShown = false;
let petSaveTimer = null;

function loadPetState() {
  try {
    const raw = JSON.parse(fs.readFileSync(petStateFile, "utf8"));
    return {
      visible: raw.visible !== false,
      x: typeof raw.x === "number" ? raw.x : null,
      y: typeof raw.y === "number" ? raw.y : null,
    };
  } catch {
    return { visible: true, x: null, y: null };
  }
}

function savePetState(patch) {
  try {
    const next = { ...loadPetState(), ...patch };
    fs.mkdirSync(path.dirname(petStateFile), { recursive: true });
    fs.writeFileSync(petStateFile, JSON.stringify(next, null, 2));
  } catch {
    // non-fatal
  }
}

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  try {
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(path.join(logDir, "desktop.log"), `${line}\n`, { mode: 0o600 });
  } catch {
    // Logging must never take the app down.
  }
}

function notify(title, body) {
  if (!Notification.isSupported()) return;
  try {
    new Notification({ title, body, icon: iconPath }).show();
  } catch (error) {
    log(`notification failed: ${error?.code ?? "error"}`);
  }
}

/**
 * Downloads (Markdown/JSON exports) go straight to the OS downloads folder with
 * a non-colliding name; a native save dialog would block the renderer and is a
 * poor fit for the always-on desktop shell.
 */
function configureDownloads() {
  try {
    downloadsDir = process.env.HERON_DOWNLOADS_DIR || app.getPath("downloads");
    fs.mkdirSync(downloadsDir, { recursive: true });
  } catch (error) {
    log(`downloads directory unavailable: ${error?.code ?? "error"}`);
    return;
  }
  ipcMain.handle("heron:save-download", async (event, filename, data) => {
    if (!senderIsMain(event)) throw new Error("非 Heron 页面的导出请求");
    if (!downloadsDir) throw new Error("下载目录不可用");
    let buffer;
    try {
      buffer = Buffer.from(data);
    } catch {
      throw new Error("导出内容格式无效");
    }
    if (buffer.byteLength > 50 * 1024 * 1024) throw new Error("导出文件超过 50MB");
    const target = uniqueSavePath(downloadsDir, String(filename || "heron-export"));
    await fs.promises.writeFile(target, buffer, { flag: "wx", mode: 0o600 });
    log("export saved");
    notify("导出完成", "已保存到下载目录");
    return target;
  });
  ipcMain.handle("heron:pick-directory", async (event, initialPath) => {
    if (!senderIsMain(event)) throw new Error("非 Heron 页面的目录选择请求");
    const defaultPath =
      typeof initialPath === "string" && initialPath.trim() && fs.existsSync(initialPath.trim())
        ? initialPath.trim()
        : appRoot;
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const result = await dialog.showOpenDialog(win || undefined, {
      title: "选择会话工作区文件夹",
      defaultPath,
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });
  ipcMain.handle("heron:open-path", async (event, targetPath) => {
    if (!senderIsMain(event)) throw new Error("非 Heron 页面的打开路径请求");
    if (typeof targetPath !== "string" || !targetPath.trim()) return "";
    const resolved = path.resolve(targetPath.trim());
    if (!fs.statSync(resolved, { throwIfNoEntry: false })?.isDirectory()) throw new Error("只能打开已有目录");
    return shell.openPath(resolved);
  });
  ipcMain.handle("heron:notify", async (event, title, body) => {
    if (!senderIsMain(event)) return false;
    notify(String(title || "Heron"), String(body || ""));
    return true;
  });
  ipcMain.handle("heron:show-main", async (event) => {
    if (!senderIsPet(event) && !senderIsMain(event)) return false;
    showWindow();
    return true;
  });
  ipcMain.handle("heron:toggle-pet", async (event, visible) => {
    if (!senderIsPet(event) && !senderIsMain(event)) return false;
    return togglePetWindow(typeof visible === "boolean" ? visible : undefined);
  });
  ipcMain.handle("heron:get-pet-visible", async (event) => {
    if (!senderIsPet(event) && !senderIsMain(event)) return false;
    return Boolean(petWindow && !petWindow.isDestroyed() && petWindow.isVisible());
  });
  ipcMain.handle("heron:move-pet-by", async (event, dx, dy) => {
    if (!senderIsPet(event)) return false;
    if (!petWindow || petWindow.isDestroyed()) return false;
    const [x, y] = petWindow.getPosition();
    const nx = Math.round(x + Number(dx || 0));
    const ny = Math.round(y + Number(dy || 0));
    petWindow.setPosition(nx, ny);
    clearTimeout(petSaveTimer);
    petSaveTimer = setTimeout(() => savePetState({ x: nx, y: ny }), 350);
    return true;
  });
  ipcMain.handle("heron:pet-ignore-mouse", async (event, ignore) => {
    if (!senderIsPet(event)) return false;
    if (!petWindow || petWindow.isDestroyed()) return false;
    petWindow.setIgnoreMouseEvents(Boolean(ignore), { forward: true });
    return true;
  });
  ipcMain.handle("pet:context-menu", async (event) => {
    if (!senderIsPet(event)) return false;
    if (!petWindow || petWindow.isDestroyed()) return false;
    const sendPetCommand = (command) => {
      if (petWindow && !petWindow.isDestroyed()) petWindow.webContents.send("pet:command", command);
    };
    const menu = Menu.buildFromTemplate([
      { label: "和 Heron 聊天", click: () => sendPetCommand("open-chat") },
      { label: "更换形象", click: () => sendPetCommand("open-studio") },
      { label: "打开主窗口", click: () => showWindow() },
      { type: "separator" },
      { label: "隐藏桌宠", click: () => togglePetWindow(false) },
    ]);
    menu.popup({ window: petWindow });
    return true;
  });
  session.defaultSession.on("will-download", (event, item, contents) => {
    if (!ownsPage(contents, mainWindow, backend.current?.baseUrl)) {
      event.preventDefault();
      return;
    }
    try {
      const target = uniqueSavePath(downloadsDir, item.getFilename() || "heron-export");
      item.setSavePath(target);
      item.once("done", (_doneEvent, state) => {
        if (state === "completed") {
          log("download saved");
          notify("导出完成", "已保存到下载目录");
        } else {
          log(`download ${state}`);
        }
      });
    } catch (error) {
      log(`download handling failed: ${error?.code ?? "error"}`);
    }
  });
}

/**
 * Renderer-owned title bar IPC. Every handler verifies that the sender is the
 * main Heron window: a compromised pet window (or any other webContents) must
 * never be able to minimise, maximise or close the main window.
 */
function configureWindowControls() {
  ipcMain.handle("heron:window-minimize", (event) => {
    if (!senderIsMain(event)) return false;
    mainWindow.minimize();
    return true;
  });
  ipcMain.handle("heron:window-toggle-maximize", (event) => {
    if (!senderIsMain(event)) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.handle("heron:window-close", (event) => {
    if (!senderIsMain(event)) return false;
    mainWindow.close();
    return true;
  });
  ipcMain.handle("heron:window-is-maximized", (event) => {
    if (!senderIsMain(event)) return false;
    return mainWindow.isMaximized();
  });
  ipcMain.handle("heron:window-state", (event) => {
    if (!senderIsMain(event)) return false;
    return {
      maximized: mainWindow.isMaximized(),
      fullScreen: mainWindow.isFullScreen(),
      platform: process.platform,
    };
  });
}

/**
 * Hosts an installer may be downloaded from. GitHub release assets start at
 * github.com and redirect to its asset CDN; integrity is enforced by the
 * SHA-256 digest GitHub publishes for every asset, so the redirect target
 * itself does not need to be pinned.
 */
const UPDATE_DOWNLOAD_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);

function isLoopbackHost(hostname) {
  return /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(hostname);
}

/** A custom feed (HERON_UPDATE_FEED_URL) may serve installers from its own host. */
function customFeedUrl() {
  try {
    return process.env.HERON_UPDATE_FEED_URL ? new URL(process.env.HERON_UPDATE_FEED_URL) : null;
  } catch {
    return null;
  }
}

function assertInstallerUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || ""));
  } catch {
    throw new Error("更新地址无效");
  }
  const feed = customFeedUrl();
  const host = url.hostname.toLowerCase();
  if (url.protocol === "https:") {
    if (UPDATE_DOWNLOAD_HOSTS.has(host)) return url;
    if (feed && feed.hostname.toLowerCase() === host) return url;
    throw new Error(`更新包地址不在允许的发布域名内：${host}`);
  }
  // Plain http only for a loopback test feed explicitly configured by the user.
  if (url.protocol === "http:" && isLoopbackHost(host) && feed && isLoopbackHost(feed.hostname)) return url;
  throw new Error("更新包只允许从 https 地址下载");
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    fs.createReadStream(file)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * Open the installer download response.
 *
 * Electron's `net.fetch` runs through Chromium's network stack, so it honours
 * the system proxy / PAC configuration exactly like the browser. That is the
 * fix for in-app updates crawling on proxied networks: Node's global fetch
 * (undici) has its own HTTP stack and ignores system proxies. The `net` module
 * is only usable after the app is ready, and `configureUpdates()` is called from
 * `boot()` inside `app.whenReady()`, so the handler always runs after ready.
 *
 * Node's global fetch stays as the fallback for non-Electron contexts/tests and
 * as a safety net if Chromium cannot open the request at all (it is not retried
 * once a response started streaming).
 */
async function fetchInstallerResponse(url, options) {
  if (app.isReady() && typeof net?.fetch === "function") {
    try {
      log("update download: using Chromium net stack (system proxy/PAC)");
      const response = await net.fetch(url, options);
      return { response, transport: "chromium-net" };
    } catch (error) {
      if (options?.signal?.aborted) throw error;
      log(`update download: Chromium net stack failed (${error?.code ?? "error"}); retrying with Node fetch`);
    }
  } else {
    log("update download: Electron net stack unavailable, using Node fetch");
  }
  const response = await fetch(url, options);
  return { response, transport: "node-fetch" };
}

/**
 * Installer download / install IPC.
 *
 * The renderer is never trusted with *what* gets downloaded or executed: it
 * only names the version it wants. The main process reads that release from
 * its own backend (`/api/updates`), checks the URL against the release-host
 * allowlist, requires the published SHA-256, streams to a `.part` file with
 * progress, verifies, and remembers the verified file. `install` runs only that
 * remembered file, after re-hashing it, and takes no path from the renderer.
 */
function configureUpdates() {
  /** @type {{ path: string, sha256: string, version: string } | null} */
  let verifiedInstaller = null;
  /** @type {AbortController | null} */
  let activeDownload = null;

  const sendProgress = (payload) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      mainWindow.webContents.send("heron:update-progress", payload);
    } catch {
      // window closing
    }
  };

  async function readLatestRelease() {
    const server = backend.current;
    if (!server) throw new Error("本地服务尚未就绪");
    const response = await fetch(`${server.baseUrl}/api/updates`, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`读取更新状态失败（HTTP ${response.status}）`);
    const body = await response.json();
    return body?.update ?? null;
  }

  ipcMain.handle("heron:update-info", (event) => {
    if (!senderIsMain(event)) return null;
    if (verifiedInstaller && !fs.existsSync(verifiedInstaller.path)) verifiedInstaller = null;
    return {
      packaged: isPackaged,
      platform: process.platform,
      version: app.getVersion(),
      updatesDir,
      feedUrl: customFeedUrl()?.origin ?? "",
      downloaded: verifiedInstaller
        ? { version: verifiedInstaller.version, path: verifiedInstaller.path, sha256: verifiedInstaller.sha256 }
        : null,
    };
  });

  ipcMain.handle("heron:update-download", async (event, payload) => {
    if (!senderIsMain(event)) throw new Error("非 Heron 主窗口的更新请求");
    if (activeDownload) throw new Error("已有更新包正在下载");
    const wantedVersion = String(payload?.version ?? "").replace(/^v/i, "");
    const snapshot = await readLatestRelease();
    const release = snapshot?.latest;
    if (!release || !snapshot.available) throw new Error("当前没有可安装的新版本");
    if (wantedVersion && release.version !== wantedVersion) {
      throw new Error(`更新状态已变化：最新版本是 v${release.version}，请重新检查更新`);
    }
    if (!release.downloadUrl) throw new Error("该版本没有适合本机的安装包，请打开发布页手动下载");
    const url = assertInstallerUrl(release.downloadUrl);
    const expectedSha = typeof release.sha256 === "string" ? release.sha256.toLowerCase() : "";
    if (!/^[a-f0-9]{64}$/.test(expectedSha)) {
      throw new Error("该版本没有发布 SHA-256 校验值，为安全起见请打开发布页手动下载");
    }

    const safeName =
      String(release.assetName || `Heron-${release.version}-Setup.exe`)
        .replace(/[\\/:*?"<>|]/g, "_")
        .slice(0, 120) || "Heron-Update.exe";
    fs.mkdirSync(updatesDir, { recursive: true });
    const target = path.join(updatesDir, safeName);
    const partial = `${target}.part`;

    // Already downloaded and still intact: skip the ~150MB re-download.
    if (fs.existsSync(target)) {
      try {
        if ((await sha256File(target)) === expectedSha) {
          verifiedInstaller = { path: target, sha256: expectedSha, version: release.version };
          const bytes = fs.statSync(target).size;
          sendProgress({ received: bytes, total: bytes, done: true });
          return { path: target, bytes, sha256: expectedSha, filename: safeName, version: release.version };
        }
      } catch {
        // fall through to a fresh download
      }
      fs.rmSync(target, { force: true });
    }

    const controller = new AbortController();
    activeDownload = controller;
    const maxBytes = 400 * 1024 * 1024;
    try {
      const { response, transport } = await fetchInstallerResponse(url, {
        headers: { "user-agent": `Heron/${app.getVersion()} updater` },
        redirect: "follow",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]),
      });
      if (!response.ok || !response.body) throw new Error(`下载更新包失败（HTTP ${response.status}）`);
      const total = Number(response.headers.get("content-length")) || Number(release.assetSize) || 0;
      const hash = createHash("sha256");
      let received = 0;
      let lastSent = 0;
      const hasher = new Transform({
        transform(chunk, _encoding, callback) {
          received += chunk.length;
          if (received > maxBytes) {
            callback(new Error("更新包超过 400MB，已中止下载"));
            return;
          }
          hash.update(chunk);
          const now = Date.now();
          if (now - lastSent > 200) {
            lastSent = now;
            sendProgress({ received, total });
          }
          callback(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(response.body), hasher, fs.createWriteStream(partial));
      const sha256 = hash.digest("hex");
      if (sha256 !== expectedSha) {
        throw Object.assign(new Error("更新包校验失败：SHA-256 不一致，已删除下载文件"), { code: "SHA_MISMATCH" });
      }
      fs.renameSync(partial, target);
      verifiedInstaller = { path: target, sha256, version: release.version };
      sendProgress({ received, total: total || received, done: true });
      log(`update downloaded via ${transport} (${received} bytes)`);
      return { path: target, bytes: received, sha256, filename: safeName, version: release.version };
    } catch (error) {
      try {
        fs.rmSync(partial, { force: true });
      } catch {
        // ignore partial cleanup failure
      }
      if (controller.signal.aborted) throw new Error("已取消下载");
      throw error;
    } finally {
      activeDownload = null;
    }
  });

  ipcMain.handle("heron:update-cancel", (event) => {
    if (!senderIsMain(event)) return false;
    if (!activeDownload) return false;
    activeDownload.abort();
    return true;
  });

  ipcMain.handle("heron:update-install", async (event) => {
    if (!senderIsMain(event)) throw new Error("非 Heron 主窗口的安装请求");
    const installer = verifiedInstaller;
    if (!installer || !fs.existsSync(installer.path)) throw new Error("请先下载并校验安装包");
    const root = path.resolve(updatesDir) + path.sep;
    if (!path.resolve(installer.path).startsWith(root)) throw new Error("安装包不在 Heron 更新目录内");
    // The file sat on disk between download and click: verify it again.
    if ((await sha256File(installer.path)) !== installer.sha256) {
      verifiedInstaller = null;
      fs.rmSync(installer.path, { force: true });
      throw new Error("安装包在下载后被修改，已删除，请重新下载");
    }
    const error = await shell.openPath(installer.path);
    if (error) throw new Error(error);
    log("installer launched");
    notify("正在安装 Heron 更新", "Heron 将退出以便安装；安装完成后在最后一页勾选「运行 Heron」或从开始菜单打开。");
    setTimeout(() => {
      app.quit();
    }, 900);
    return true;
  });

  ipcMain.handle("heron:update-open-release", async (event, rawUrl) => {
    if (!senderIsMain(event)) return false;
    let url;
    try {
      url = new URL(String(rawUrl || ""));
    } catch {
      throw new Error("发布页地址无效");
    }
    if (url.protocol !== "https:" || !externalLink(url.href, backend.current?.baseUrl)) throw new Error("发布页只允许 https 地址");
    await shell.openExternal(url.toString());
    return true;
  });
}

const senderIsMain = (event) => trustedSender(event, mainWindow, backend.current?.baseUrl);
const senderIsPet = (event) => trustedSender(event, petWindow, backend.current?.baseUrl, true);

function guardNavigation(win, pet = false) {
  const open = (url) => {
    const target = externalLink(url, backend.current?.baseUrl);
    if (target) void shell.openExternal(target).catch(() => log("external link failed"));
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    open(url);
    return { action: "deny" };
  });
  for (const name of ["will-navigate", "will-redirect"]) {
    win.webContents.on(name, (event, url) => {
      if (event.isMainFrame === false) return;
      const destination = event.url ?? url;
      if (isAppPage(destination, backend.current?.baseUrl, pet)) return;
      event.preventDefault();
      if (name === "will-navigate") open(destination);
    });
  }
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

const backend = createBackendRecovery({
  log,
  delay,
  async launch({onExit,attempt,signal}) {
    const port = await findFreePort(8787);
    signal.throwIfAborted();
    log(`starting backend on 127.0.0.1:${port} (attempt ${attempt})`);
    const handle = await startServer({
      entry: path.join(appRoot, "dist", "server", "index.js"),
      port,
      dataDir,
      logDir,
      cwd: appRoot,
      env: { HERON_DESKTOP: "1", HERON_WORKSPACE_ROOT: dataDir, HERON_LEGACY_DATA_DIR: legacyDataDir },
      onOutput: (text) => process.stdout.write(`[server] ${text}`),
      onExit,
      signal,
    });
    log(`backend ready at ${handle.baseUrl}`);
    return handle;
  },
  async reload(handle) {
    const windows = [];
    if (mainWindow && !mainWindow.isDestroyed()) windows.push(mainWindow.loadURL(handle.baseUrl));
    if (petWindow && !petWindow.isDestroyed()) windows.push(petWindow.loadURL(`${handle.baseUrl}/?mode=pet`));
    await Promise.all(windows);
  },
  onLimit() {
    notify("Heron 服务已停止", "多次重启失败，请查看日志后重新打开 Heron。");
  },
});

const { createTracker, sendCommand } = require("./lib/skydive.cjs");
const tracker = createTracker({
  file: path.join(userData,"skydive-consent.json"),
  request: (user,body) => sendCommand(backend.current?.child,user,body),
  available: () => process.platform === "win32" && !!tray && !tray.isDestroyed() && !quitting,
  idle: () => powerMonitor.getSystemIdleState(120) !== "active",
  createObserver: () => require("./lib/skydive-vision.cjs").openObserver(nativeImage),
  notify: (status,active) => {
    tray?.setToolTip(active ? "Heron · 桌面活动 · "+status : "Heron");
    rebuildTrayMenu();
  },
  confirm: async (message,detail,highCost=false) => (await dialog.showMessageBox(mainWindow,{
    type:highCost?"warning":"question",title:"Heron · Open Skydive",message,detail,buttons:["取消", highCost?"确认费用并开启":"确认"],defaultId:0,cancelId:0,
  })).response===1,
});
function configureSkydive() {
  ipcMain.handle("heron:skydive", (event,input) => {
    if (!senderIsMain(event)) throw Error("仅限本机主窗口");
    if (input?.action==="bind") return tracker.bind(typeof input.user==="string" ? input.user : null);
    return tracker.command(input);
  });
  powerMonitor.on("lock-screen",()=>tracker.hold("lock",true));
  powerMonitor.on("unlock-screen",()=>tracker.hold("lock",false));
  powerMonitor.on("suspend",()=>tracker.hold("sleep",true));
  powerMonitor.on("resume",()=>tracker.hold("sleep",false));
}

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    return;
  }
  const displays = screen.getAllDisplays().map((display) => display.workArea);
  const state = loadWindowState(windowStateFile, displays);
  mainWindow = new BrowserWindow({
    ...state.bounds,
    minWidth: MIN_WINDOW.width,
    minHeight: MIN_WINDOW.height,
    show: false,
    title: APP_NAME,
    icon: iconPath,
    backgroundColor: "#0b1f1d",
    autoHideMenuBar: true,
    // Heron draws its own title bar: the renderer owns the Heron menu, the
    // sidebar toggle and the right-side window controls. Native frames would
    // give us two title bars on Windows and break the custom layout.
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  if (state.maximized) mainWindow.maximize();

  const publishWindowState = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      mainWindow.webContents.send("heron:window-state", {
        maximized: mainWindow.isMaximized(),
        fullScreen: mainWindow.isFullScreen(),
        platform: process.platform,
      });
    } catch {
      // window is closing
    }
  };
  mainWindow.on("maximize", publishWindowState);
  mainWindow.on("unmaximize", publishWindowState);
  mainWindow.on("enter-full-screen", publishWindowState);
  mainWindow.on("leave-full-screen", publishWindowState);

  let saveTimer = null;
  const saveNow = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    saveWindowState(windowStateFile, {
      bounds: mainWindow.getNormalBounds(),
      maximized: mainWindow.isMaximized(),
    });
  };
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  };
  mainWindow.on("resize", scheduleSave);
  mainWindow.on("move", scheduleSave);
  mainWindow.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    saveNow();
    mainWindow.hide();
    if (!closeHintShown && !isE2E) {
      closeHintShown = true;
      notify("Heron 仍在后台运行", "关闭窗口不会停止服务，可从托盘菜单退出。");
    }
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  mainWindow.once("ready-to-show", () => {
    if (!startHidden) mainWindow.show();
  });
  guardNavigation(mainWindow);
  mainWindow.webContents.on("render-process-gone",()=>tracker.bind(null));
  mainWindow.webContents.on("did-start-navigation",(details)=>{
    if (details.isMainFrame && !details.isSameDocument) tracker.bind(null);
  });
  mainWindow.webContents.on("did-fail-load", (_event, code) => log("did-fail-load code=" + code));
  mainWindow.loadFile(path.join(__dirname, "splash.html"));
}

function createPetWindow() {
  const server = backend.current;
  if (isE2E || !server) return null;
  if (petWindow && !petWindow.isDestroyed()) return petWindow;
  const workArea = screen.getPrimaryDisplay().workArea;
  const saved = loadPetState();
  const width = 410;
  const height = 520;
  const defaultX = Math.max(workArea.x, workArea.x + workArea.width - width - 12);
  const defaultY = Math.max(workArea.y, workArea.y + workArea.height - height - 8);
  const x =
    typeof saved.x === "number" && saved.x >= workArea.x - 200 && saved.x <= workArea.x + workArea.width - 80
      ? saved.x
      : defaultX;
  const y =
    typeof saved.y === "number" && saved.y >= workArea.y - 100 && saved.y <= workArea.y + workArea.height - 80
      ? saved.y
      : defaultY;

  petWindow = new BrowserWindow({
    x,
    y,
    width,
    height,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    show: false,
    title: "Heron 陪伴桌宠",
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  try {
    petWindow.setAlwaysOnTop(true, "floating");
    petWindow.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
  } catch {
    // platform-optional
  }

  petWindow.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    petWindow.hide();
    savePetState({ visible: false });
    rebuildTrayMenu();
  });
  petWindow.on("closed", () => {
    petWindow = null;
  });
  guardNavigation(petWindow, true);
  petWindow.once("ready-to-show", () => {
    if (petWindow && !petWindow.isDestroyed() && loadPetState().visible) {
      petWindow.showInactive();
      petWindow.setIgnoreMouseEvents(true, { forward: true });
    }
  });
  void petWindow.loadURL(`${server.baseUrl}/?mode=pet`);
  log("pet window created");
  return petWindow;
}

function togglePetWindow(forceVisible) {
  if (isE2E || !backend.current) return false;
  if (!petWindow || petWindow.isDestroyed()) {
    savePetState({ visible: true });
    createPetWindow();
    rebuildTrayMenu();
    return true;
  }
  const nextVisible = typeof forceVisible === "boolean" ? forceVisible : !petWindow.isVisible();
  if (nextVisible) {
    petWindow.show();
    petWindow.setIgnoreMouseEvents(true, { forward: true });
    // Replay the opening "wake up and wave" animation when the pet is called
    // back from hiding (the renderer only reloads on first creation).
    petWindow.webContents.send("pet:command", "show-greeting");
  } else {
    petWindow.hide();
  }
  savePetState({ visible: nextVisible });
  rebuildTrayMenu();
  return nextVisible;
}

function rebuildTrayMenu() {
  if (!tray) return;
  const petVisible = Boolean(petWindow && !petWindow.isDestroyed() && petWindow.isVisible());
  const menu = Menu.buildFromTemplate([
    { label: "打开 Heron 主窗口", click: showWindow },
    ...(tracker.active ? [{ label:"暂停桌面活动 · "+tracker.status, click:()=>void tracker.pause().catch(error=>dialog.showErrorBox("暂停桌面活动",error.message)) }] : []),
    {
      label: "显示陪伴桌宠",
      type: "checkbox",
      checked: petVisible,
      click: (item) => togglePetWindow(item.checked),
    },
    { type: "separator" },
    { label: "打开数据目录", click: () => void shell.openPath(dataDir) },
    { label: "打开日志目录", click: () => void shell.openPath(logDir) },
    { type: "separator" },
    ...(isPackaged
      ? [
          {
            label: "开机启动",
            type: "checkbox",
            checked: app.getLoginItemSettings().openAtLogin,
            click: (item) => {
              app.setLoginItemSettings({ openAtLogin: item.checked, args: ["--hidden"] });
              log(`openAtLogin=${item.checked}`);
            },
          },
          { type: "separator" },
        ]
      : []),
    {
      label: "退出 Heron",
      click: () => {
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  if (tray) return;
  try {
    const image = createTrayImage();
    tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image);
    tray.setToolTip("Heron");
    rebuildTrayMenu();
    tray.on("click", showWindow);
    tray.on("double-click", showWindow);
    log("tray created");
  } catch (error) {
    log(`tray unavailable: ${error?.code ?? "error"}`);
  }
}

function buildMenu() {
  const template = [];
  if (process.platform === "darwin") template.push({ role: "appMenu" });
  template.push(
    {
      label: "文件",
      submenu: [
        { label: "打开数据目录", click: () => void shell.openPath(dataDir) },
        { label: "打开日志目录", click: () => void shell.openPath(logDir) },
        { type: "separator" },
        { role: "quit", label: "退出 Heron" },
      ],
    },
    {
      label: "编辑",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "视图",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "帮助",
      submenu: [
        { label: `版本 ${app.getVersion()}`, enabled: false },
        { label: "打开 Heron 首页", click: () => void shell.openExternal("https://github.com/lianzheng95/heron-agent") },
      ],
    },
  );
  return Menu.buildFromTemplate(template);
}

async function boot() {
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(allowPermission(mainWindow, backend.current?.baseUrl, contents, permission, details));
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin, details) =>
    allowPermission(mainWindow, backend.current?.baseUrl, contents, permission, details, origin),
  );
  configureSkydive();
  configureDownloads();
  configureWindowControls();
  configureUpdates();
  Menu.setApplicationMenu(buildMenu());
  createWindow();
  try {
    await backend.start();
  } catch (error) {
    if (quitting) return;
    log(`startup failed: ${error?.code ?? "error"}`);
    if (!isE2E) dialog.showErrorBox("Heron 启动失败", error.message);
    app.exit(1);
    return;
  }
  if (quitting) return;
  createTray();
  if (mainWindow && !mainWindow.isDestroyed() && backend.current) await mainWindow.loadURL(backend.current.baseUrl);
  if (quitting) return;
  if (!isE2E && loadPetState().visible) createPetWindow();
  app.on("activate", showWindow);
}

const gotLock = isE2E || app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.whenReady().then(boot).catch((error) => {
    if (quitting) return;
    log(`boot failed: ${error.name}`);
    if (!isE2E) dialog.showErrorBox("Heron 启动失败", String(error.message ?? error));
    void backend.stop().catch((error) => log(`backend stop failed: ${error?.code ?? "error"}`)).finally(() => app.exit(1));
  });
}

app.on("before-quit", (event) => {
  if (backendStopped) return;
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  tracker.bind(null);
  if (petWindow && !petWindow.isDestroyed()) {
    try {
      petWindow.destroy();
    } catch {
      // ignore
    }
    petWindow = null;
  }
  backend
    .stop()
    .catch((error) => log(`server stop failed: ${error?.code ?? "error"}`))
    .finally(() => {
      backendStopped = true;
      app.quit();
    });
});

app.on("will-quit", () => {
  try {
    tray.destroy();
  } catch {
    // best effort
  }
  tray = null;
});

app.on("window-all-closed", () => {
  // Closing the window only hides it; the local service keeps running from the
  // tray so the always-on agent is not interrupted by an accidental close. If
  // the tray could not be created, quit instead of leaving an invisible app.
  if (quitting || !tray) app.quit();
});

process.on("uncaughtException", (error) => {
  log(`uncaught exception: ${error.name}`);
});
process.on("unhandledRejection", (reason) => {
  log(`unhandled rejection: ${reason instanceof Error ? reason.name : "unknown"}`);
});

log(`main process started (packaged=${isPackaged})`);
