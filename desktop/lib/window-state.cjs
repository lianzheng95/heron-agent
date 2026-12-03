const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_WINDOW = { width: 1_280, height: 860 };
const MIN_WINDOW = { width: 980, height: 640 };

/** Keep a persisted size sane; positions are validated against real displays. */
function sanitizeBounds(raw, displays) {
  if (!raw || typeof raw !== "object") return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const width = Number(raw.width);
  const height = Number(raw.height);
  if (![x, y, width, height].every(Number.isFinite)) return null;
  if (width < MIN_WINDOW.width || height < MIN_WINDOW.height) return null;

  const bounds = {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
  if (!Array.isArray(displays) || displays.length === 0) return bounds;
  const visible = displays.some(
    (display) =>
      bounds.x < display.x + display.width &&
      bounds.x + bounds.width > display.x &&
      bounds.y < display.y + display.height &&
      bounds.y + bounds.height > display.y,
  );
  return visible ? bounds : null;
}

function loadWindowState(file, displays = []) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const bounds = sanitizeBounds(raw.bounds, displays) ?? DEFAULT_WINDOW;
    return { bounds, maximized: Boolean(raw.maximized) };
  } catch {
    return { bounds: DEFAULT_WINDOW, maximized: false };
  }
}

function saveWindowState(file, state) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  } catch {
    // A window position is not worth failing the app over.
  }
}

module.exports = {
  DEFAULT_WINDOW,
  MIN_WINDOW,
  loadWindowState,
  sanitizeBounds,
  saveWindowState,
};
