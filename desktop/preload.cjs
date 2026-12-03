const { contextBridge, ipcRenderer } = require("electron");

/**
 * Minimal desktop bridge. The renderer keeps using the same HTTP API as the web
 * build; this only tells the UI that it is running inside the desktop shell and
 * provides the one native capability the browser lacks: saving an exported file
 * without going through Chromium's blob-download path.
 */
contextBridge.exposeInMainWorld(
  "heronDesktop",
  Object.freeze({
    isDesktop: true,
    platform: process.platform,
    versions: Object.freeze({
      electron: process.versions.electron,
      node: process.versions.node,
      chrome: process.versions.chrome,
    }),
    saveDownload: (filename, data) => ipcRenderer.invoke("heron:save-download", filename, data),
  }),
);
