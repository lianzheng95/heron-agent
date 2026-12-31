const { contextBridge, ipcRenderer } = require("electron");

/**
 * Minimal desktop bridge exposing native OS capabilities:
 * saving exports, choosing a local workspace folder, opening folders in Explorer/Finder,
 * showing tray notifications, and controlling the transparent always-on-top companion pet window.
 */
contextBridge.exposeInMainWorld(
  "heronDesktop",
  Object.freeze({
    isDesktop: true,
    skydive: (input) => ipcRenderer.invoke("heron:skydive", input),
    platform: process.platform,
    versions: Object.freeze({
      electron: process.versions.electron,
      node: process.versions.node,
      chrome: process.versions.chrome,
    }),
    saveDownload: (filename, data) => ipcRenderer.invoke("heron:save-download", filename, data),
    pickDirectory: (initialPath) => ipcRenderer.invoke("heron:pick-directory", initialPath),
    openPath: (targetPath) => ipcRenderer.invoke("heron:open-path", targetPath),
    notify: (title, body) => ipcRenderer.invoke("heron:notify", title, body),
    showMainWindow: () => ipcRenderer.invoke("heron:show-main"),
    /** Update installer handoff; the server owns release detection. */
    updates: Object.freeze({
      info: () => ipcRenderer.invoke("heron:update-info"),
      /** Only names the version; the main process resolves URL + SHA-256 itself. */
      download: (payload) => ipcRenderer.invoke("heron:update-download", { version: payload?.version }),
      cancel: () => ipcRenderer.invoke("heron:update-cancel"),
      /** Runs the installer verified by the last download; takes no path. */
      install: () => ipcRenderer.invoke("heron:update-install"),
      openRelease: (url) => ipcRenderer.invoke("heron:update-open-release", url),
      onProgress: (callback) => {
        if (typeof callback !== "function") return () => undefined;
        const listener = (_event, progress) => callback(progress);
        ipcRenderer.on("heron:update-progress", listener);
        return () => ipcRenderer.removeListener("heron:update-progress", listener);
      },
    }),
    /** Renderer title bar controls (the main window is frameless). */
    windowControls: Object.freeze({
      minimize: () => ipcRenderer.invoke("heron:window-minimize"),
      toggleMaximize: () => ipcRenderer.invoke("heron:window-toggle-maximize"),
      close: () => ipcRenderer.invoke("heron:window-close"),
      isMaximized: () => ipcRenderer.invoke("heron:window-is-maximized"),
      getState: () => ipcRenderer.invoke("heron:window-state"),
      onStateChange: (callback) => {
        if (typeof callback !== "function") return () => undefined;
        const listener = (_event, state) => callback(state);
        ipcRenderer.on("heron:window-state", listener);
        return () => ipcRenderer.removeListener("heron:window-state", listener);
      },
    }),
    togglePetWindow: (visible) => ipcRenderer.invoke("heron:toggle-pet", visible),
    getPetVisible: () => ipcRenderer.invoke("heron:get-pet-visible"),
    movePetBy: (dx, dy) => ipcRenderer.invoke("heron:move-pet-by", dx, dy),
    setPetIgnoreMouse: (ignore) => ipcRenderer.invoke("heron:pet-ignore-mouse", ignore),
    showPetContextMenu: () => ipcRenderer.invoke("pet:context-menu"),
    onPetCommand: (callback) => {
      if (typeof callback !== "function") return () => undefined;
      const listener = (_event, command) => callback(String(command || ""));
      ipcRenderer.on("pet:command", listener);
      return () => ipcRenderer.removeListener("pet:command", listener);
    },
  }),
);
