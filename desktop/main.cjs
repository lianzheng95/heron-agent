const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  screen,
  session,
  shell,
} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { delay, findFreePort, startServer } = require("./lib/server.cjs");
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
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR || null;
const portableRoot = portableDir ? path.join(portableDir, "HeronData") : null;
const defaultUserData = portableRoot
  ? path.join(portableRoot, "profile")
  : isPackaged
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
const dataDir =
  process.env.DATA_DIR ||
  (portableRoot ? path.join(portableRoot, "data") : isPackaged ? path.join(userData, "data") : path.join(appRoot, "data"));
const logDir =
  process.env.HERON_LOG_DIR ||
  (portableRoot ? path.join(portableRoot, "logs") : isPackaged ? path.join(userData, "logs") : path.join(appRoot, "logs"));
const windowStateFile = process.env.HERON_WINDOW_STATE || path.join(userData, "window-state.json");
const iconPath = path.join(appRoot, "assets", "brand", "heron.ico");

let mainWindow = null;
let tray = null;
let server = null;
let downloadsDir = null;
let quitting = false;
let starting = false;
let restartTimer = null;
let restartAttempt = 0;
let closeHintShown = false;

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  try {
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(path.join(logDir, "desktop.log"), `${line}\n`);
  } catch {
    // Logging must never take the app down.
  }
}

function notify(title, body) {
  if (!Notification.isSupported()) return;
  try {
    new Notification({ title, body, icon: iconPath }).show();
  } catch (error) {
    log(`notification failed: ${error.message}`);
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
    log(`downloads directory unavailable: ${error.message}`);
    return;
  }
  ipcMain.handle("heron:save-download", async (event, filename, data) => {
    if (!isAppUrl(event.sender.getURL())) throw new Error("非 Heron 页面的导出请求");
    if (!downloadsDir) throw new Error("下载目录不可用");
    let buffer;
    try {
      buffer = data instanceof ArrayBuffer ? Buffer.from(data) : Buffer.from(data);
    } catch {
      throw new Error("导出内容格式无效");
    }
    if (buffer.byteLength > 50 * 1024 * 1024) throw new Error("导出文件超过 50MB");
    const target = uniqueSavePath(downloadsDir, String(filename || "heron-export"));
    await fs.promises.writeFile(target, buffer);
    log(`export saved: ${target}`);
    notify("导出完成", `已保存到 ${target}`);
    return target;
  });
  session.defaultSession.on("will-download", (_event, item) => {
    try {
      const target = uniqueSavePath(downloadsDir, item.getFilename() || "heron-export");
      item.setSavePath(target);
      item.once("done", (_doneEvent, state) => {
        if (state === "completed") {
          log(`download saved: ${target}`);
          notify("导出完成", `已保存到 ${target}`);
        } else {
          log(`download ${state}: ${target}`);
        }
      });
    } catch (error) {
      log(`download handling failed: ${error.message}`);
    }
  });
}

function isAppUrl(url) {
  if (!server) return false;
  try {
    return new URL(url).origin === new URL(server.baseUrl).origin;
  } catch {
    return false;
  }
}

function isExternal(url) {
  return /^https?:/i.test(url) && !isAppUrl(url);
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

async function startBackend() {
  starting = true;
  let lastError = null;
  for (let attempt = 0; attempt < 3 && !quitting; attempt += 1) {
    const port = await findFreePort(8787);
    log(`starting backend on 127.0.0.1:${port} (attempt ${attempt + 1})`);
    try {
      server = await startServer({
        entry: path.join(appRoot, "dist", "server", "index.js"),
        port,
        dataDir,
        logDir,
        cwd: appRoot,
        env: { HERON_DESKTOP: "1" },
        onOutput: (text) => process.stdout.write(`[server] ${text}`),
        onExit: handleServerExit,
      });
      starting = false;
      restartAttempt = 0;
      log(`backend ready at ${server.baseUrl} (data=${dataDir})`);
      return;
    } catch (error) {
      lastError = error;
      log(error.message);
      await delay(600);
    }
  }
  starting = false;
  throw lastError ?? new Error("无法启动本地服务");
}

function handleServerExit({ code, signal }) {
  if (quitting || starting) return;
  server = null;
  log(`backend exited unexpectedly (code=${code}, signal=${signal ?? "-"})`);
  scheduleRestart();
}

function scheduleRestart() {
  if (quitting || restartTimer) return;
  restartAttempt += 1;
  if (restartAttempt > 5) {
    log("backend restart limit reached");
    notify("Heron 服务已停止", "多次重启失败，请查看日志后重新打开 Heron。");
    return;
  }
  const wait = Math.min(30_000, 1_000 * 2 ** (restartAttempt - 1));
  log(`restarting backend in ${wait}ms`);
  restartTimer = setTimeout(async () => {
    restartTimer = null;
    try {
      await startBackend();
      if (mainWindow && !mainWindow.isDestroyed()) await mainWindow.loadURL(server.baseUrl);
    } catch (error) {
      log(`restart failed: ${error.message}`);
      scheduleRestart();
    }
  }, wait);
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
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  if (state.maximized) mainWindow.maximize();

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
    if (!startHidden || isE2E) mainWindow.show();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternal(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    if (isExternal(url)) void shell.openExternal(url);
  });
  mainWindow.webContents.on("did-fail-load", (_event, code, description, url) => {
    log(`did-fail-load code=${code} ${description} ${url}`);
  });
  mainWindow.loadFile(path.join(__dirname, "splash.html"));
}

function createTray() {
  if (tray) return;
  try {
    const image = nativeImage.createFromPath(iconPath);
    tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image);
    tray.setToolTip("Heron");
    const menu = Menu.buildFromTemplate([
      { label: "打开 Heron", click: showWindow },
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
          quitting = true;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(menu);
    tray.on("click", showWindow);
    tray.on("double-click", showWindow);
    log("tray created");
  } catch (error) {
    log(`tray unavailable: ${error.message}`);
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
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(["notifications", "clipboard-read", "clipboard-sanitized-write"].includes(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) =>
    ["notifications", "clipboard-read", "clipboard-sanitized-write"].includes(permission),
  );
  configureDownloads();
  Menu.setApplicationMenu(buildMenu());
  createWindow();
  try {
    await startBackend();
  } catch (error) {
    log(`startup failed: ${error.message}`);
    if (!isE2E) dialog.showErrorBox("Heron 启动失败", error.message);
    app.exit(1);
    return;
  }
  if (mainWindow && !mainWindow.isDestroyed()) await mainWindow.loadURL(server.baseUrl);
  createTray();
  app.on("activate", showWindow);
}

const gotLock = isE2E || app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.whenReady().then(boot).catch((error) => {
    log(`boot failed: ${error.stack ?? error.message}`);
    if (!isE2E) dialog.showErrorBox("Heron 启动失败", String(error.message ?? error));
    app.exit(1);
  });
}

app.on("before-quit", (event) => {
  if (quitting) return;
  quitting = true;
  if (restartTimer) clearTimeout(restartTimer);
  const active = server;
  server = null;
  if (!active) return;
  event.preventDefault();
  active
    .stop()
    .catch((error) => log(`server stop failed: ${error.message}`))
    .finally(() => app.quit());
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
  log(`uncaught exception: ${error.stack ?? error.message}`);
});
process.on("unhandledRejection", (reason) => {
  log(`unhandled rejection: ${reason instanceof Error ? reason.stack : String(reason)}`);
});

log(`main process started (packaged=${isPackaged}, root=${appRoot}, data=${dataDir})`);
