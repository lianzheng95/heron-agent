/**
 * Per-user SQLite database for the office suite.
 *
 * Why a second database instead of adding tables to `alwayson.db`:
 *
 *   - the control-plane schema is versioned and migrated as one unit; the
 *     office suite evolves much faster and must not risk a control-plane
 *     migration the agent lifecycle depends on;
 *   - a user's office data is still one portable file inside their own folder
 *     (`<user>/.heron/office.db`), so backup/copy/delete keeps working exactly
 *     like the rest of `<user>/`.
 *
 * Documents (docs/sheets/slides) are stored as JSON documents in one column,
 * with index columns (title, starred, trashed, folder, updated_at, text) for
 * listing, search and the recycle bin. Writes are synchronous on purpose: the
 * server is single-process and a request must never observe a half-written
 * document.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { Store } from "../store.js";
import { upgradeSqlite } from "../sqlite-upgrade.js";

export const OFFICE_SCHEMA_VERSION = 3;

const OFFICE_SCHEMA = `
CREATE TABLE IF NOT EXISTS office_folders (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  parent_id  TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS office_docs (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  folder_id     TEXT,
  icon          TEXT,
  cover         TEXT,
  starred       INTEGER NOT NULL DEFAULT 0,
  trashed       INTEGER NOT NULL DEFAULT 0,
  trashed_at    TEXT,
  content_json  TEXT NOT NULL,
  text_content  TEXT NOT NULL DEFAULT '',
  word_count    INTEGER NOT NULL DEFAULT 0,
  revision      INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS office_docs_list ON office_docs (trashed, updated_at DESC);
CREATE INDEX IF NOT EXISTS office_docs_folder ON office_docs (folder_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS office_doc_versions (
  id           TEXT PRIMARY KEY,
  doc_id       TEXT NOT NULL,
  title        TEXT NOT NULL,
  content_json TEXT NOT NULL,
  label        TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS office_doc_versions_doc ON office_doc_versions (doc_id, created_at DESC);

CREATE TABLE IF NOT EXISTS office_doc_comments (
  id          TEXT PRIMARY KEY,
  doc_id      TEXT NOT NULL,
  block_id    TEXT,
  anchor_text TEXT,
  author      TEXT NOT NULL,
  body        TEXT NOT NULL,
  resolved    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS office_doc_comments_doc ON office_doc_comments (doc_id, created_at);

CREATE TABLE IF NOT EXISTS office_sheets (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  folder_id     TEXT,
  icon          TEXT,
  starred       INTEGER NOT NULL DEFAULT 0,
  trashed       INTEGER NOT NULL DEFAULT 0,
  trashed_at    TEXT,
  content_json  TEXT NOT NULL,
  text_content  TEXT NOT NULL DEFAULT '',
  revision      INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS office_sheets_list ON office_sheets (trashed, updated_at DESC);
CREATE INDEX IF NOT EXISTS office_sheets_folder ON office_sheets (folder_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS office_slides (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  folder_id     TEXT,
  icon          TEXT,
  starred       INTEGER NOT NULL DEFAULT 0,
  trashed       INTEGER NOT NULL DEFAULT 0,
  trashed_at    TEXT,
  content_json  TEXT NOT NULL,
  text_content  TEXT NOT NULL DEFAULT '',
  revision      INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS office_slides_list ON office_slides (trashed, updated_at DESC);
CREATE INDEX IF NOT EXISTS office_slides_folder ON office_slides (folder_id, updated_at DESC);

-- Immutable exports are attachments. Resolve their folder and visibility
-- through the live owner so moves, trash and restore cannot leave stale links.
CREATE TABLE IF NOT EXISTS office_archives (
  id TEXT PRIMARY KEY,
  app TEXT NOT NULL CHECK(app IN ('docs','sheets','slides')),
  item_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  filename TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  body BLOB NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(app,item_id,revision,sha256)
);
CREATE VIEW IF NOT EXISTS office_archive_owners AS
  SELECT 'docs' AS app,id,title,folder_id,revision FROM office_docs WHERE trashed=0
  UNION ALL SELECT 'sheets',id,title,folder_id,revision FROM office_sheets WHERE trashed=0
  UNION ALL SELECT 'slides',id,title,folder_id,revision FROM office_slides WHERE trashed=0;
CREATE TRIGGER IF NOT EXISTS office_docs_purge_archives AFTER DELETE ON office_docs BEGIN
  DELETE FROM office_archives WHERE app='docs' AND item_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS office_sheets_purge_archives AFTER DELETE ON office_sheets BEGIN
  DELETE FROM office_archives WHERE app='sheets' AND item_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS office_slides_purge_archives AFTER DELETE ON office_slides BEGIN
  DELETE FROM office_archives WHERE app='slides' AND item_id=OLD.id;
END;
`;

export type OfficeRow = Record<string, unknown>;

function bindParams(params: readonly unknown[]): Array<string | number | bigint | null | Uint8Array> {
  return params.map((value) => {
    if (value === undefined || value === null) return null;
    if (typeof value === "boolean") return value ? 1 : 0;
    if (typeof value === "number" || typeof value === "string" || typeof value === "bigint") return value;
    if (value instanceof Uint8Array) return value;
    throw new Error(`unsupported SQLite parameter type: ${typeof value}`);
  });
}

/** Thin synchronous wrapper with a prepared-statement cache (mirrors server/db.ts). */
export class OfficeDb {
  readonly file: string;
  readonly handle: DatabaseSync;
  private statements = new Map<string, StatementSync>();
  private txDepth = 0;

  constructor(file: string) {
    this.file = file;
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.handle = new DatabaseSync(file);
    this.handle.exec("PRAGMA journal_mode = WAL");
    this.handle.exec("PRAGMA synchronous = NORMAL");
    this.handle.exec("PRAGMA busy_timeout = 5000");
    upgradeSqlite(this.handle, {
      file,
      label: "office",
      targetVersion: OFFICE_SCHEMA_VERSION,
      schema: OFFICE_SCHEMA,
      migrate: (fromVersion) => this.migrate(fromVersion),
      warn: (message, details) => console.warn(`[office-db] ${message} ${JSON.stringify(details)}`),
    });
  }

  /**
   * Forward-only migrations. `office.db` lives inside the user folder, so it can
   * be old for a long time; every step must be idempotent. Runs inside the
   * single upgrade transaction opened by `upgradeSqlite`.
   */
  private migrate(version: number): void {
    // v3 only adds tables, a view and triggers in OFFICE_SCHEMA.
    if (version < 1) {
      // v1 is the initial schema (CREATE TABLE IF NOT EXISTS above).
    }
    if (version < 2) {
      // v2: optimistic concurrency. Every document/sheet/deck carries a
      // revision that increments on each mutation; writers may pass an
      // expected revision and get a 409 instead of silently overwriting.
      for (const table of ["office_docs", "office_sheets", "office_slides"]) {
        this.addColumnIfMissing(table, "revision", "INTEGER NOT NULL DEFAULT 1");
      }
    }
  }

  private addColumnIfMissing(table: string, column: string, definition: string): void {
    const columns = this.handle.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (columns.some((entry) => entry.name === column)) return;
    this.handle.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }

  private statement(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.handle.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  run(sql: string, ...params: unknown[]): { changes: number; lastInsertRowid: number | bigint } {
    const result = this.statement(sql).run(...bindParams(params));
    return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
  }

  get<T = OfficeRow>(sql: string, ...params: unknown[]): T | undefined {
    return this.statement(sql).get(...bindParams(params)) as T | undefined;
  }

  all<T = OfficeRow>(sql: string, ...params: unknown[]): T[] {
    return this.statement(sql).all(...bindParams(params)) as T[];
  }

  exec(sql: string): void {
    this.handle.exec(sql);
  }

  count(table: string, where = "1 = 1", ...params: unknown[]): number {
    const row = this.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, ...params);
    return Number(row?.n ?? 0);
  }

  transaction<T>(fn: () => T): T {
    if (this.txDepth > 0) return fn();
    this.txDepth = 1;
    this.handle.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.handle.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.handle.exec("ROLLBACK");
      } catch {
        // preserve the original error
      }
      throw error;
    } finally {
      this.txDepth = 0;
    }
  }

  close(): void {
    this.statements.clear();
    this.handle.close();
  }
}

/** `<user>/.heron/office.db` — inside the user's own portable folder. */
export function officeDbPath(store: Pick<Store, "systemDir">): string {
  return path.join(store.systemDir, "office.db");
}

// One connection per database file. The server is single-process; per-user
// stores are loaded once and live for the process lifetime.
const connections = new Map<string, OfficeDb>();

export function officeDb(store: Pick<Store, "systemDir">): OfficeDb {
  const file = officeDbPath(store);
  const existing = connections.get(file);
  if (existing) return existing;
  const created = new OfficeDb(file);
  connections.set(file, created);
  return created;
}

/**
 * A lazily-connecting handle.
 *
 * Mounting the office routes must not open (and keep open) a SQLite file for
 * every user: on Windows an open handle makes the user directory unremovable,
 * which breaks user deletion, tests that clean up temporary stores, and "copy
 * the folder" backups. The connection is created on the first actual office
 * request and then shared through the normal cache.
 */
export function lazyOfficeDb(store: Pick<Store, "systemDir">): OfficeDb {
  let real: OfficeDb | undefined;
  const resolve = (): OfficeDb => (real ??= officeDb(store));
  return new Proxy({} as OfficeDb, {
    get(_target, property) {
      const db = resolve();
      const value = Reflect.get(db, property, db);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(db) : value;
    },
    set(_target, property, value) {
      Reflect.set(resolve(), property, value);
      return true;
    },
    has(_target, property) {
      return property in resolve();
    },
  });
}

/** Close and forget the connection for a user (used by tests and shutdown). */
export function closeOfficeDb(store: Pick<Store, "systemDir">): void {
  const file = officeDbPath(store);
  const existing = connections.get(file);
  if (!existing) return;
  try {
    existing.close();
  } finally {
    connections.delete(file);
  }
}

export function closeAllOfficeDbs(): void {
  for (const [file, db] of connections) {
    try {
      db.close();
    } catch {
      // already closed
    }
    connections.delete(file);
  }
}
