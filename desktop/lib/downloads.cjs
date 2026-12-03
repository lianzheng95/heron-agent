const fs = require("node:fs");
const path = require("node:path");

/** Make a filesystem-safe, non-colliding filename for a download. */
function uniqueSavePath(dir, filename, exists = fs.existsSync) {
  const raw = path.basename(String(filename || "heron-export")).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim();
  const safe = raw || "heron-export";
  let candidate = path.join(dir, safe);
  if (!exists(candidate)) return candidate;
  const ext = path.extname(safe);
  const stem = ext ? safe.slice(0, -ext.length) : safe;
  for (let index = 1; index < 1_000; index += 1) {
    candidate = path.join(dir, `${stem} (${index})${ext}`);
    if (!exists(candidate)) return candidate;
  }
  return path.join(dir, `${stem}-${Date.now()}${ext}`);
}

module.exports = { uniqueSavePath };
