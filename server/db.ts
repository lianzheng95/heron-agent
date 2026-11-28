import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

export const SCHEMA_VERSION = 11;

/**
 * Operational state lives in SQLite (WAL) so that a crash, an OS sleep, or a
 * power loss cannot lose the queue/lease/timer transitions. Configuration that
 * contains secrets (API keys) stays in `config.json`, outside the database.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sources (
  id                    TEXT PRIMARY KEY,
  name                  TEXT NOT NULL,
  type                  TEXT NOT NULL,
  config_json           TEXT NOT NULL,
  created_at            TEXT NOT NULL,
  last_checked_at       TEXT,
  last_error            TEXT,
  health                TEXT NOT NULL DEFAULT 'ok',
  consecutive_failures  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS source_seen (
  source_id     TEXT NOT NULL,
  dedupe_key    TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (source_id, dedupe_key)
);

CREATE TABLE IF NOT EXISTS monitors (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  intent          TEXT NOT NULL,
  source_ids_json TEXT NOT NULL,
  enabled         INTEGER NOT NULL DEFAULT 1,
  volume_json     TEXT NOT NULL,
  output_json     TEXT,
  tools_json      TEXT,
  group_name      TEXT,
  max_summary_chars INTEGER,
  created_at      TEXT NOT NULL,
  last_batch_at   TEXT,
  retry_at        TEXT
);

CREATE TABLE IF NOT EXISTS intent_history (
  id         TEXT PRIMARY KEY,
  monitor_id TEXT NOT NULL,
  intent     TEXT NOT NULL,
  source     TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS intent_history_monitor ON intent_history (monitor_id, created_at);

CREATE TABLE IF NOT EXISTS pending_items (
  monitor_id    TEXT NOT NULL,
  source_id     TEXT NOT NULL,
  source_name   TEXT NOT NULL,
  external_id   TEXT NOT NULL,
  title         TEXT NOT NULL,
  url           TEXT NOT NULL,
  abstract      TEXT,
  published_at  TEXT,
  discovered_at TEXT NOT NULL,
  PRIMARY KEY (monitor_id, source_id, external_id)
);

CREATE TABLE IF NOT EXISTS events (
  id            TEXT PRIMARY KEY,
  source_id     TEXT NOT NULL,
  dedupe_key    TEXT NOT NULL,
  title         TEXT NOT NULL,
  url           TEXT NOT NULL,
  abstract      TEXT,
  published_at  TEXT,
  received_at   TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'new',
  routed_count  INTEGER NOT NULL DEFAULT 0,
  UNIQUE (source_id, dedupe_key)
);

CREATE TABLE IF NOT EXISTS timers (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,
  key          TEXT NOT NULL UNIQUE,
  fire_at      TEXT NOT NULL,
  interval_ms  INTEGER,
  jitter_ms    INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT,
  status       TEXT NOT NULL DEFAULT 'active',
  created_at   TEXT NOT NULL,
  last_fired_at TEXT,
  fired_count  INTEGER NOT NULL DEFAULT 0,
  missed_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tasks (
  id               TEXT PRIMARY KEY,
  monitor_id       TEXT,
  session_id       TEXT,
  source_id        TEXT NOT NULL,
  source_name      TEXT NOT NULL,
  event_id         TEXT,
  external_id      TEXT NOT NULL,
  title            TEXT NOT NULL,
  url              TEXT NOT NULL,
  abstract         TEXT,
  published_at     TEXT,
  status           TEXT NOT NULL,
  summary          TEXT,
  error            TEXT,
  cancel_reason    TEXT,
  priority         INTEGER NOT NULL DEFAULT 0,
  attempts         INTEGER NOT NULL DEFAULT 0,
  lease_owner      TEXT,
  lease_expires_at TEXT,
  run_id           TEXT,
  demo             INTEGER NOT NULL DEFAULT 0,
  bookmarked       INTEGER NOT NULL DEFAULT 0,
  bookmarked_at    TEXT,
  bookmark_rank    INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  started_at       TEXT,
  finished_at      TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS tasks_monitor_external
  ON tasks (monitor_id, external_id)
  WHERE monitor_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS tasks_status_created ON tasks (status, created_at);
CREATE INDEX IF NOT EXISTS tasks_monitor_status ON tasks (monitor_id, status);

CREATE TABLE IF NOT EXISTS runs (
  id            TEXT PRIMARY KEY,
  task_id       TEXT NOT NULL,
  status        TEXT NOT NULL,
  provider      TEXT,
  model         TEXT,
  steps         INTEGER NOT NULL DEFAULT 0,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd      REAL NOT NULL DEFAULT 0,
  error         TEXT,
  trace_path    TEXT,
  started_at    TEXT NOT NULL,
  ended_at      TEXT
);

CREATE INDEX IF NOT EXISTS runs_task ON runs (task_id);

CREATE TABLE IF NOT EXISTS outbox (
  id                TEXT PRIMARY KEY,
  task_id           TEXT,
  monitor_id        TEXT,
  channel           TEXT NOT NULL DEFAULT 'local',
  target            TEXT,
  title             TEXT NOT NULL,
  body              TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'draft',
  requires_approval INTEGER NOT NULL DEFAULT 0,
  approved_at       TEXT,
  attempts          INTEGER NOT NULL DEFAULT 0,
  error             TEXT,
  next_attempt_at   TEXT,
  created_at        TEXT NOT NULL,
  sent_at           TEXT
);

CREATE INDEX IF NOT EXISTS outbox_status_created ON outbox (status, created_at);

CREATE TABLE IF NOT EXISTS tool_calls (
  id           TEXT PRIMARY KEY,
  run_id       TEXT,
  task_id      TEXT,
  monitor_id   TEXT,
  name         TEXT NOT NULL,
  args_json    TEXT,
  status       TEXT NOT NULL,
  error        TEXT,
  output_chars INTEGER NOT NULL DEFAULT 0,
  duration_ms  INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS tool_calls_created ON tool_calls (created_at);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  pinned     INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         TEXT PRIMARY KEY,
  session_id TEXT,
  role       TEXT NOT NULL,
  text       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  thinking   TEXT,
  tools_json TEXT,
  usage_json TEXT,
  context_json TEXT
);

CREATE INDEX IF NOT EXISTS chat_created ON chat_messages (created_at);

CREATE TABLE IF NOT EXISTS sessions (
  id             TEXT PRIMARY KEY,
  monitor_id     TEXT,
  title          TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'running',
  task_ids_json  TEXT NOT NULL DEFAULT '[]',
  item_count     INTEGER NOT NULL DEFAULT 0,
  done_count     INTEGER NOT NULL DEFAULT 0,
  cancelled_count INTEGER NOT NULL DEFAULT 0,
  failed_count   INTEGER NOT NULL DEFAULT 0,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_usd       REAL NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL,
  finished_at    TEXT
);

CREATE INDEX IF NOT EXISTS sessions_created ON sessions (created_at);
CREATE INDEX IF NOT EXISTS sessions_monitor ON sessions (monitor_id, created_at);
`;

export type Row = Record<string, unknown>;

function bindParams(params: readonly unknown[]): Array<string | number | bigint | null | Uint8Array> {
  return params.map((value) => {
    if (value === undefined || value === null) return null;
    if (typeof value === "boolean") return value ? 1 : 0;
    if (typeof value === "number" || typeof value === "string" || typeof value === "bigint") return value;
    if (value instanceof Uint8Array) return value;
    throw new Error(`unsupported SQLite parameter type: ${typeof value}`);
  });
}

/**
 * Thin synchronous wrapper around `node:sqlite` with a prepared-statement
 * cache. Everything in this app is single-process, so synchronous SQL keeps
 * the scheduler simple: a tick cannot interleave with a half-written task.
 */
export class Db {
  readonly file: string;
  readonly handle: DatabaseSync;
  private statements = new Map<string, StatementSync>();

  constructor(file: string) {
    this.file = file;
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.handle = new DatabaseSync(file);
    this.handle.exec("PRAGMA journal_mode = WAL");
    this.handle.exec("PRAGMA synchronous = NORMAL");
    this.handle.exec("PRAGMA foreign_keys = ON");
    this.handle.exec("PRAGMA busy_timeout = 5000");
    this.handle.exec(SCHEMA);
    this.migrate();
    this.setMeta("schema_version", String(SCHEMA_VERSION));
  }

  /**
   * Forward-only migrations. Every step must be idempotent: an existing v0.0.2
   * database has tables but not the columns added in v0.0.3.
   */
  private migrate(): void {
    const version = Number(this.handle.prepare("PRAGMA user_version").get()?.user_version ?? 0);
    if (version < 2) {
      this.addColumnIfMissing("monitors", "output_json", "TEXT");
      this.addColumnIfMissing("monitors", "tools_json", "TEXT");
      this.addColumnIfMissing("outbox", "requires_approval", "INTEGER NOT NULL DEFAULT 0");
      this.addColumnIfMissing("outbox", "approved_at", "TEXT");
      this.addColumnIfMissing("outbox", "error", "TEXT");
      this.addColumnIfMissing("outbox", "target", "TEXT");
    }
    if (version < 3) {
      this.addColumnIfMissing("monitors", "retry_at", "TEXT");
    }
    if (version < 4) {
      this.addColumnIfMissing("tasks", "bookmarked", "INTEGER NOT NULL DEFAULT 0");
    }
    if (version < 5) {
      this.addColumnIfMissing("monitors", "group_name", "TEXT");
    }
    if (version < 6) {
      this.addColumnIfMissing("tasks", "bookmarked_at", "TEXT");
      this.addColumnIfMissing("tasks", "bookmark_rank", "INTEGER NOT NULL DEFAULT 0");
    }
    if (version < 11) {
      // One-off and scheduled work: a task can carry its own instruction, and a
      // schedule holds an instruction plus when it should fire next.
      this.addColumnIfMissing("tasks", "instruction", "TEXT");
      this.handle.exec(
        `CREATE TABLE IF NOT EXISTS schedules (
           id           TEXT PRIMARY KEY,
           instruction  TEXT NOT NULL,
           time_of_day  TEXT NOT NULL,
           frequency    TEXT NOT NULL,
           weekday      INTEGER,
           enabled      INTEGER NOT NULL DEFAULT 1,
           next_at      TEXT NOT NULL,
           last_run_at  TEXT,
           created_at   TEXT NOT NULL
         )`,
      );
      this.handle.exec("CREATE INDEX IF NOT EXISTS schedules_due ON schedules (enabled, next_at)");
    }
    if (version < 10) {
      this.addColumnIfMissing("chat_sessions", "pinned", "INTEGER NOT NULL DEFAULT 0");
      this.addColumnIfMissing("chat_messages", "context_json", "TEXT");
    }
    if (version < 9) {
      this.handle.exec("CREATE TABLE IF NOT EXISTS chat_sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)");
      this.addColumnIfMissing("chat_messages", "session_id", "TEXT");
      this.handle.exec("CREATE INDEX IF NOT EXISTS chat_messages_session ON chat_messages (session_id, created_at)");
      const existing = this.handle.prepare("SELECT id, text, created_at FROM chat_messages ORDER BY created_at ASC LIMIT 1").get() as
        | { id: string; text: string; created_at: string }
        | undefined;
      const sessionId = "chat_default";
      const now = new Date().toISOString();
      this.handle
        .prepare("INSERT OR IGNORE INTO chat_sessions (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .run(sessionId, "新对话", existing?.created_at ?? now, existing?.created_at ?? now);
      this.handle.prepare("UPDATE chat_messages SET session_id = ? WHERE session_id IS NULL").run(sessionId);
    }
    if (version < 8) {
      this.addColumnIfMissing("monitors", "max_summary_chars", "INTEGER");
      this.addColumnIfMissing("tasks", "session_id", "TEXT");
      this.addColumnIfMissing("runs", "trace_path", "TEXT");
      this.addColumnIfMissing("chat_messages", "usage_json", "TEXT");
      this.handle.exec("CREATE INDEX IF NOT EXISTS tasks_session ON tasks (session_id)");
    }
    this.handle.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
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

  get<T = Row>(sql: string, ...params: unknown[]): T | undefined {
    return this.statement(sql).get(...bindParams(params)) as T | undefined;
  }

  all<T = Row>(sql: string, ...params: unknown[]): T[] {
    return this.statement(sql).all(...bindParams(params)) as T[];
  }

  exec(sql: string): void {
    this.handle.exec(sql);
  }

  transaction<T>(fn: () => T): T {
    this.handle.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.handle.exec("COMMIT");
      return result;
    } catch (error) {
      this.handle.exec("ROLLBACK");
      throw error;
    }
  }

  setMeta(key: string, value: string): void {
    this.run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
  }

  getMeta(key: string): string | undefined {
    const row = this.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", key);
    return row?.value;
  }

  count(table: string, where = "1 = 1", ...params: unknown[]): number {
    const row = this.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, ...params);
    return Number(row?.n ?? 0);
  }

  close(): void {
    this.statements.clear();
    this.handle.close();
  }
}
