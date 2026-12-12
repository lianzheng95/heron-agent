import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Single source of truth for the release version: `package.json`.
 *
 * The update checker compares this value with the latest GitHub release, and
 * electron-builder stamps the installer from the same file, so the two can no
 * longer drift apart (a stale hard-coded constant made an upgraded install keep
 * offering the release it had just installed).
 *
 * Resolved at runtime by walking up from this module to the nearest
 * `package.json` named `heron-agent`, which covers `server/` (tsx),
 * `dist/server/` (build + packaged app) and `dist-test/server/` (tests).
 */
const PACKAGE_NAME = "heron-agent";

function readPackageVersion(): string {
  try {
    let dir = path.dirname(fileURLToPath(import.meta.url));
    for (let depth = 0; depth < 5; depth += 1) {
      const candidate = path.join(dir, "package.json");
      if (fs.existsSync(candidate)) {
        const pkg = JSON.parse(fs.readFileSync(candidate, "utf8")) as { name?: unknown; version?: unknown };
        if (pkg.name === PACKAGE_NAME && typeof pkg.version === "string" && pkg.version.trim()) {
          return pkg.version.trim();
        }
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // fall through
  }
  return "0.0.0";
}

export const VERSION = readPackageVersion();

/** Default client identifier for the gateway, the HTTP kit and built-in plugins. */
export const USER_AGENT = `Heron/${VERSION}`;
