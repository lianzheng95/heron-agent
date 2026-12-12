import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

/**
 * Shared open/upgrade routine for Heron's SQLite files (`alwayson.db`,
 * `office.db`). Guarantees that an app upgrade can never leave a user's
 * database half-migrated or unrecoverable:
 *
 * 1. **Pre-upgrade snapshot.** Before an existing database is migrated to a
 *    newer schema, a consistent copy is written with `VACUUM INTO` to
 *    `<db dir>/backups/pre-upgrade-<label>-v<from>-to-v<to>-<time>.db`.
 * 2. **Atomic migration.** Schema creation, every migration step and the new
 *    `user_version` commit in one transaction; a failure rolls everything back.
 * 3. **Downgrade guard.** When an older Heron opens a database written by a
 *    newer one (the user reinstalled an older build), migrations are skipped
 *    and `user_version` is NOT lowered, so upgrading again stays correct.
 */
export interface SqliteUpgradeResult {
  fromVersion: number;
  toVersion: number;
  /** The database was written by a newer Heron than this one. */
  newerThanApp: boolean;
  snapshotPath?: string;
}

const KEEP_PRE_UPGRADE_SNAPSHOTS = 5;

function hasUserTables(handle: DatabaseSync): boolean {
  const row = handle.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").get() as
    | { n: number }
    | undefined;
  return Number(row?.n ?? 0) > 0;
}

function pruneSnapshots(dir: string, label: string): void {
  try {
    const prefix = `pre-upgrade-${label}-`;
    const files = fs
      .readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && name.endsWith(".db"))
      .sort((a, b) => fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs);
    for (const name of files.slice(KEEP_PRE_UPGRADE_SNAPSHOTS)) fs.rmSync(path.join(dir, name), { force: true });
  } catch {
    // best effort
  }
}

export function upgradeSqlite(
  handle: DatabaseSync,
  options: {
    file: string;
    label: string;
    targetVersion: number;
    schema: string;
    migrate: (fromVersion: number) => void;
    warn?: (message: string, details: Record<string, unknown>) => void;
  },
): SqliteUpgradeResult {
  const fromVersion = Number((handle.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined)?.user_version ?? 0);
  const result: SqliteUpgradeResult = { fromVersion, toVersion: options.targetVersion, newerThanApp: false };

  if (fromVersion > options.targetVersion) {
    // Written by a newer Heron. Additive schemas keep older code working;
    // never run old migrations over it and never lower its version marker.
    handle.exec(options.schema);
    result.newerThanApp = true;
    result.toVersion = fromVersion;
    options.warn?.("sqlite_newer_than_app", { file: options.file, dbVersion: fromVersion, appVersion: options.targetVersion });
    return result;
  }

  if (fromVersion < options.targetVersion && options.file !== ":memory:" && hasUserTables(handle)) {
    const dir = path.join(path.dirname(options.file), "backups");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const snapshot = path.join(dir, `pre-upgrade-${options.label}-v${fromVersion}-to-v${options.targetVersion}-${stamp}.db`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      handle.exec(`VACUUM INTO '${snapshot.replaceAll("'", "''")}'`);
      result.snapshotPath = snapshot;
      pruneSnapshots(dir, options.label);
    } catch (error) {
      // The migration below is still atomic; a snapshot failure (e.g. disk
      // full) is reported but must not lock the user out of their data.
      options.warn?.("sqlite_pre_upgrade_snapshot_failed", {
        file: options.file,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  handle.exec("BEGIN IMMEDIATE");
  try {
    handle.exec(options.schema);
    options.migrate(fromVersion);
    handle.exec(`PRAGMA user_version = ${options.targetVersion}`);
    handle.exec("COMMIT");
  } catch (error) {
    try {
      handle.exec("ROLLBACK");
    } catch {
      // already rolled back
    }
    throw error;
  }
  return result;
}
