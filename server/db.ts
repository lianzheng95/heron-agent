import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { upgradeSqlite, type SqliteUpgradeResult } from "./sqlite-upgrade.js";

export const SCHEMA_VERSION = 27;

/**
 * Operational state lives in SQLite (WAL) so that a crash, an OS sleep, or a
 * power loss cannot lose the queue/lease/timer transitions. Configuration that
 * contains secrets (API keys) stays in `config.json`, outside the database.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS task_contracts (
  id TEXT NOT NULL, revision INTEGER NOT NULL, parent_id TEXT, session_id TEXT,
  task_id TEXT, run_id TEXT, spec TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(id, revision)
);
CREATE INDEX IF NOT EXISTS contract_session ON task_contracts(session_id,created_at);
CREATE INDEX IF NOT EXISTS contract_run ON task_contracts(run_id);
CREATE TABLE IF NOT EXISTS task_evidence (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, contract_id TEXT NOT NULL,
  revision INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL,
  FOREIGN KEY(contract_id,revision) REFERENCES task_contracts(id,revision)
);
CREATE INDEX IF NOT EXISTS evidence_contract ON task_evidence(contract_id,revision,seq);
CREATE TABLE IF NOT EXISTS interaction_requests (
  id TEXT PRIMARY KEY, contract_id TEXT NOT NULL, revision INTEGER NOT NULL, category TEXT NOT NULL,
  subject TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL, resolved_at TEXT,
  FOREIGN KEY(contract_id,revision) REFERENCES task_contracts(id,revision)
);
CREATE UNIQUE INDEX IF NOT EXISTS open_question ON interaction_requests(contract_id,revision,category,subject) WHERE state='pending';
CREATE TABLE IF NOT EXISTS action_receipts (
  action_id TEXT PRIMARY KEY, contract_id TEXT NOT NULL, revision INTEGER NOT NULL,
  state TEXT NOT NULL, updated_at TEXT NOT NULL,
  FOREIGN KEY(contract_id,revision) REFERENCES task_contracts(id,revision)
);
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
  id                     TEXT PRIMARY KEY,
  name                   TEXT NOT NULL,
  intent                 TEXT NOT NULL,
  source_ids_json        TEXT NOT NULL,
  enabled                INTEGER NOT NULL DEFAULT 1,
  volume_json            TEXT NOT NULL,
  output_json            TEXT,
  tools_json             TEXT,
  group_name             TEXT,
  workspace_dir          TEXT,
  max_summary_chars      INTEGER,
  origin_type            TEXT,
  origin_chat_session_id TEXT,
  origin_chat_message_id TEXT,
  provenance_tags_json   TEXT,
  created_at             TEXT NOT NULL,
  last_batch_at          TEXT,
  retry_at               TEXT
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
  event_id      TEXT,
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
  id                     TEXT PRIMARY KEY,
  monitor_id             TEXT,
  session_id             TEXT,
  source_id              TEXT NOT NULL,
  source_name            TEXT NOT NULL,
  event_id               TEXT,
  trigger_kind           TEXT,
  origin_chat_session_id TEXT,
  schedule_id            TEXT,
  provenance_tags_json   TEXT,
  external_id            TEXT NOT NULL,
  title                  TEXT NOT NULL,
  url                    TEXT NOT NULL,
  abstract               TEXT,
  published_at           TEXT,
  instruction            TEXT,
  status                 TEXT NOT NULL,
  summary                TEXT,
  error                  TEXT,
  cancel_reason          TEXT,
  priority               INTEGER NOT NULL DEFAULT 0,
  attempts               INTEGER NOT NULL DEFAULT 0,
  lease_owner            TEXT,
  lease_expires_at       TEXT,
  run_id                 TEXT,
  demo                   INTEGER NOT NULL DEFAULT 0,
  bookmarked             INTEGER NOT NULL DEFAULT 0,
  bookmarked_at          TEXT,
  bookmark_rank          INTEGER NOT NULL DEFAULT 0,
  workspace_dir          TEXT,
  created_at             TEXT NOT NULL,
  started_at             TEXT,
  finished_at            TEXT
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
  reply_to          TEXT,
  title             TEXT NOT NULL,
  body              TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'draft',
  requires_approval INTEGER NOT NULL DEFAULT 0,
  approved_at       TEXT,
  attempts          INTEGER NOT NULL DEFAULT 0,
  error             TEXT,
  next_attempt_at   TEXT,
  created_at        TEXT NOT NULL,
  sent_at           TEXT,
  read_at           TEXT
);

CREATE INDEX IF NOT EXISTS outbox_status_created ON outbox (status, created_at);

-- A single digest can include several task results. Historical task_id
-- only identifies the last contributor, and does not say what was sent.
CREATE TABLE IF NOT EXISTS outbox_task_links (
  outbox_id TEXT NOT NULL REFERENCES outbox(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('notice','result')),
  PRIMARY KEY (outbox_id, task_id, kind)
);
CREATE INDEX IF NOT EXISTS outbox_links_task ON outbox_task_links(task_id, outbox_id);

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
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  pinned        INTEGER NOT NULL DEFAULT 0,
  workspace_dir TEXT,
  automation_id TEXT,
  parent_session_id TEXT,
  fork_workbench_id TEXT,
  forked_from_message_id TEXT,
  forked_from_title TEXT,
  forked_at     TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id              TEXT PRIMARY KEY,
  session_id      TEXT,
  role            TEXT NOT NULL,
  text            TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  thinking        TEXT,
  tools_json      TEXT,
  usage_json      TEXT,
  context_json    TEXT,
  references_json TEXT,
  task_card_json  TEXT,
  probe_json      TEXT,
  bookmarked      INTEGER NOT NULL DEFAULT 0,
  bookmarked_at   TEXT
);

CREATE INDEX IF NOT EXISTS chat_created ON chat_messages (created_at);

CREATE TABLE IF NOT EXISTS activity_logs (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,
  source        TEXT NOT NULL,
  title         TEXT NOT NULL,
  summary       TEXT,
  target_ref    TEXT,
  url           TEXT,
  dedupe_key    TEXT NOT NULL UNIQUE,
  occurred_at   TEXT NOT NULL,
  metadata_json TEXT
);

CREATE INDEX IF NOT EXISTS activity_logs_occurred ON activity_logs (occurred_at DESC);
CREATE INDEX IF NOT EXISTS activity_logs_kind_target ON activity_logs (kind, target_ref, occurred_at DESC);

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

CREATE TABLE IF NOT EXISTS memory_items (
  id                     TEXT PRIMARY KEY,
  layer                  TEXT NOT NULL,
  dimension              TEXT NOT NULL,
  status                 TEXT NOT NULL DEFAULT 'active',
  content                TEXT NOT NULL,
  content_hash           TEXT NOT NULL,
  entity_keys_json       TEXT NOT NULL DEFAULT '[]',
  tags_json              TEXT NOT NULL DEFAULT '[]',
  source_kind            TEXT NOT NULL DEFAULT 'observation',
  monitor_id             TEXT,
  origin_chat_session_id TEXT,
  task_id                TEXT,
  schedule_id            TEXT,
  event_id               TEXT,
  provenance_tags_json   TEXT NOT NULL DEFAULT '[]',
  confidence             REAL NOT NULL DEFAULT 0.6,
  salience               REAL NOT NULL DEFAULT 0.6,
  decay_rate             REAL NOT NULL DEFAULT 0.03,
  access_count           INTEGER NOT NULL DEFAULT 1,
  evidence_count         INTEGER NOT NULL DEFAULT 1,
  pinned                 INTEGER NOT NULL DEFAULT 0,
  superseded_by          TEXT,
  merged_from_json       TEXT NOT NULL DEFAULT '[]',
  embedding_json         TEXT,
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL,
  last_accessed_at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS memory_items_status_layer ON memory_items (status, layer, updated_at);
CREATE INDEX IF NOT EXISTS memory_items_hash ON memory_items (content_hash);
CREATE INDEX IF NOT EXISTS memory_items_monitor ON memory_items (monitor_id, status);

CREATE TABLE IF NOT EXISTS memory_retrievals (
  id                TEXT PRIMARY KEY,
  query             TEXT NOT NULL,
  monitor_id        TEXT,
  returned_ids_json TEXT NOT NULL,
  strategy          TEXT NOT NULL,
  latency_ms        REAL NOT NULL DEFAULT 0,
  created_at        TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS memory_retrievals_created ON memory_retrievals (created_at);

CREATE TABLE IF NOT EXISTS memory_feedback (
  id           TEXT PRIMARY KEY,
  memory_id    TEXT NOT NULL,
  retrieval_id TEXT,
  signal       TEXT NOT NULL,
  note         TEXT,
  created_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS memory_feedback_memory ON memory_feedback (memory_id, created_at);

CREATE TABLE IF NOT EXISTS workbenches (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  scenario_id     TEXT NOT NULL,
  instructions    TEXT NOT NULL DEFAULT '',
  skill_ids_json  TEXT NOT NULL DEFAULT '[]',
  plugin_ids_json TEXT,
  chat_session_id TEXT,
  workspace_dir   TEXT,
  pinned          INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS workbenches_updated ON workbenches (pinned DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS workbench_runs (
  id              TEXT PRIMARY KEY,
  workbench_id    TEXT NOT NULL,
  task_id         TEXT NOT NULL UNIQUE,
  prompt          TEXT NOT NULL,
  skill_ids_json  TEXT NOT NULL DEFAULT '[]',
  created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS workbench_runs_workbench ON workbench_runs (workbench_id, created_at DESC);

CREATE TABLE IF NOT EXISTS workbench_artifacts (
  id              TEXT PRIMARY KEY,
  workbench_id    TEXT NOT NULL,
  run_id          TEXT,
  task_id         TEXT,
  name            TEXT NOT NULL,
  kind            TEXT NOT NULL,
  mime            TEXT NOT NULL,
  size            INTEGER NOT NULL DEFAULT 0,
  path            TEXT NOT NULL,
  source          TEXT NOT NULL DEFAULT 'manual',
  created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS workbench_artifacts_workbench ON workbench_artifacts (workbench_id, created_at DESC);

CREATE TABLE IF NOT EXISTS schedules (
  id                     TEXT PRIMARY KEY,
  name                   TEXT,
  group_name             TEXT,
  instruction            TEXT NOT NULL,
  time_of_day            TEXT NOT NULL,
  frequency              TEXT NOT NULL,
  weekday                INTEGER,
  enabled                INTEGER NOT NULL DEFAULT 1,
  next_at                TEXT NOT NULL,
  last_run_at            TEXT,
  tools_json             TEXT,
  output_json            TEXT,
  workspace_dir          TEXT,
  origin_type            TEXT,
  origin_chat_session_id TEXT,
  provenance_tags_json   TEXT,
  created_at             TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS schedules_due ON schedules (enabled, next_at);

-- One immutable grant per chat delegation. Child events share their
-- monitor's or schedule's grant. Deletion follows the owning object.
CREATE TABLE IF NOT EXISTS delegated_tools (
  task_id TEXT UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
  monitor_id TEXT UNIQUE REFERENCES monitors(id) ON DELETE CASCADE,
  schedule_id TEXT UNIQUE REFERENCES schedules(id) ON DELETE CASCADE,
  tools_json TEXT NOT NULL,
  limited_office INTEGER NOT NULL CHECK (limited_office IN (0, 1)),
  new_workbooks_only INTEGER NOT NULL CHECK (new_workbooks_only IN (0, 1) AND new_workbooks_only <= limited_office),
  CHECK ((task_id IS NOT NULL) + (monitor_id IS NOT NULL) + (schedule_id IS NOT NULL) = 1)
);

CREATE TABLE IF NOT EXISTS custom_skills (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  summary          TEXT NOT NULL,
  instructions     TEXT NOT NULL,
  prompt_template  TEXT,
  scenario_ids_json TEXT NOT NULL DEFAULT '[]',
  tools_json       TEXT NOT NULL DEFAULT '[]',
  enabled          INTEGER NOT NULL DEFAULT 1,
  origin           TEXT NOT NULL DEFAULT 'manual',
  usage_count      INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_playbooks (
  id          TEXT PRIMARY KEY,
  plugin_id   TEXT NOT NULL,
  title       TEXT NOT NULL,
  symptom     TEXT NOT NULL,
  guidance    TEXT NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 1,
  hit_count   INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS agent_playbooks_plugin ON agent_playbooks (plugin_id, enabled);

CREATE TABLE IF NOT EXISTS internal_proposals (
  id                  TEXT PRIMARY KEY,
  kind                TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'pending',
  title               TEXT NOT NULL,
  summary             TEXT NOT NULL,
  evidence_json       TEXT NOT NULL DEFAULT '[]',
  payload_json        TEXT NOT NULL DEFAULT '{}',
  backtest_json       TEXT,
  applied_resource_id TEXT,
  created_at          TEXT NOT NULL,
  resolved_at         TEXT
);

CREATE INDEX IF NOT EXISTS internal_proposals_status ON internal_proposals (status, created_at DESC);

CREATE TABLE IF NOT EXISTS evolution_commits (
  id                 TEXT PRIMARY KEY,
  proposal_id        TEXT NOT NULL,
  title              TEXT NOT NULL,
  commit_sha         TEXT,
  pre_merge_sha      TEXT,
  files_changed_json TEXT NOT NULL DEFAULT '[]',
  status             TEXT NOT NULL DEFAULT 'applied',
  created_at         TEXT NOT NULL,
  reverted_at        TEXT
);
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
  /** What opening this file did: from/to schema, pre-upgrade snapshot, downgrade. */
  readonly upgrade: SqliteUpgradeResult;
  private statements = new Map<string, StatementSync>();
  private txDepth = 0;

  constructor(file: string) {
    this.file = file;
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.handle = new DatabaseSync(file);
    this.handle.exec("PRAGMA journal_mode = WAL");
    this.handle.exec("PRAGMA synchronous = NORMAL");
    this.handle.exec("PRAGMA foreign_keys = ON");
    this.handle.exec("PRAGMA busy_timeout = 5000");
    this.upgrade = upgradeSqlite(this.handle, {
      file,
      label: "alwayson",
      targetVersion: SCHEMA_VERSION,
      schema: SCHEMA,
      migrate: (fromVersion) => this.migrate(fromVersion),
      warn: (message, details) => console.warn(`[db] ${message} ${JSON.stringify(details)}`),
    });
    if (!this.upgrade.newerThanApp) this.setMeta("schema_version", String(SCHEMA_VERSION));
  }

  /**
   * Forward-only migrations. Every step must be idempotent: an existing v0.0.2
   * database has tables but not the columns added in v0.0.3. Runs inside the
   * single upgrade transaction opened by `upgradeSqlite`.
   */
  private migrate(version: number): void {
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
    if (version < 8) {
      this.addColumnIfMissing("monitors", "max_summary_chars", "INTEGER");
      this.addColumnIfMissing("tasks", "session_id", "TEXT");
      this.addColumnIfMissing("runs", "trace_path", "TEXT");
      this.addColumnIfMissing("chat_messages", "usage_json", "TEXT");
      this.handle.exec("CREATE INDEX IF NOT EXISTS tasks_session ON tasks (session_id)");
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
        .run(sessionId, "新会话", existing?.created_at ?? now, existing?.created_at ?? now);
      this.handle.prepare("UPDATE chat_messages SET session_id = ? WHERE session_id IS NULL").run(sessionId);
    }
    if (version < 10) {
      this.addColumnIfMissing("chat_sessions", "pinned", "INTEGER NOT NULL DEFAULT 0");
      this.addColumnIfMissing("chat_messages", "context_json", "TEXT");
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
    if (version < 12) {
      // A Feishu result can be delivered as a threaded reply to the message that
      // triggered the task, so the outbox has to remember that message id.
      this.addColumnIfMissing("outbox", "reply_to", "TEXT");
    }
    if (version < 13) {
      // Periodic profile questions are attached to the assistant turn that
      // triggered them, so they survive a reload and can be answered later.
      this.addColumnIfMissing("chat_messages", "probe_json", "TEXT");
    }
    if (version < 14) {
      this.handle.exec(
        `CREATE TABLE IF NOT EXISTS memory_items (
           id               TEXT PRIMARY KEY,
           layer            TEXT NOT NULL,
           dimension        TEXT NOT NULL,
           status           TEXT NOT NULL DEFAULT 'active',
           content          TEXT NOT NULL,
           content_hash     TEXT NOT NULL,
           entity_keys_json TEXT NOT NULL DEFAULT '[]',
           tags_json        TEXT NOT NULL DEFAULT '[]',
           source_kind      TEXT NOT NULL DEFAULT 'observation',
           monitor_id       TEXT,
           confidence       REAL NOT NULL DEFAULT 0.6,
           salience         REAL NOT NULL DEFAULT 0.6,
           decay_rate       REAL NOT NULL DEFAULT 0.03,
           access_count     INTEGER NOT NULL DEFAULT 1,
           evidence_count   INTEGER NOT NULL DEFAULT 1,
           pinned           INTEGER NOT NULL DEFAULT 0,
           superseded_by    TEXT,
           merged_from_json TEXT NOT NULL DEFAULT '[]',
           embedding_json   TEXT,
           created_at       TEXT NOT NULL,
           updated_at       TEXT NOT NULL,
           last_accessed_at TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS memory_items_status_layer ON memory_items (status, layer, updated_at);
         CREATE INDEX IF NOT EXISTS memory_items_hash ON memory_items (content_hash);
         CREATE INDEX IF NOT EXISTS memory_items_monitor ON memory_items (monitor_id, status);
         CREATE TABLE IF NOT EXISTS memory_retrievals (
           id                TEXT PRIMARY KEY,
           query             TEXT NOT NULL,
           monitor_id        TEXT,
           returned_ids_json TEXT NOT NULL,
           strategy          TEXT NOT NULL,
           latency_ms        REAL NOT NULL DEFAULT 0,
           created_at        TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS memory_retrievals_created ON memory_retrievals (created_at);
         CREATE TABLE IF NOT EXISTS memory_feedback (
           id           TEXT PRIMARY KEY,
           memory_id    TEXT NOT NULL,
           retrieval_id TEXT,
           signal       TEXT NOT NULL,
           note         TEXT,
           created_at   TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS memory_feedback_memory ON memory_feedback (memory_id, created_at);`,
      );
    }
    if (version < 15) {
      // End-to-end provenance & lineage links across chats, monitors, schedules,
      // inbox events, task results, and Memory RSI items.
      this.addColumnIfMissing("monitors", "origin_type", "TEXT");
      this.addColumnIfMissing("monitors", "origin_chat_session_id", "TEXT");
      this.addColumnIfMissing("monitors", "origin_chat_message_id", "TEXT");
      this.addColumnIfMissing("monitors", "provenance_tags_json", "TEXT");

      this.addColumnIfMissing("schedules", "origin_type", "TEXT");
      this.addColumnIfMissing("schedules", "origin_chat_session_id", "TEXT");
      this.addColumnIfMissing("schedules", "provenance_tags_json", "TEXT");

      this.addColumnIfMissing("pending_items", "event_id", "TEXT");

      this.addColumnIfMissing("tasks", "trigger_kind", "TEXT");
      this.addColumnIfMissing("tasks", "origin_chat_session_id", "TEXT");
      this.addColumnIfMissing("tasks", "schedule_id", "TEXT");
      this.addColumnIfMissing("tasks", "provenance_tags_json", "TEXT");
      this.handle.exec("CREATE INDEX IF NOT EXISTS tasks_origin_chat ON tasks (origin_chat_session_id)");
      this.handle.exec("CREATE INDEX IF NOT EXISTS tasks_schedule ON tasks (schedule_id)");
      this.handle.exec("CREATE INDEX IF NOT EXISTS tasks_event ON tasks (event_id)");

      this.addColumnIfMissing("memory_items", "origin_chat_session_id", "TEXT");
      this.addColumnIfMissing("memory_items", "task_id", "TEXT");
      this.addColumnIfMissing("memory_items", "schedule_id", "TEXT");
      this.addColumnIfMissing("memory_items", "event_id", "TEXT");
      this.addColumnIfMissing("memory_items", "provenance_tags_json", "TEXT NOT NULL DEFAULT '[]'");
      this.handle.exec("CREATE INDEX IF NOT EXISTS memory_items_chat ON memory_items (origin_chat_session_id)");
      this.handle.exec("CREATE INDEX IF NOT EXISTS memory_items_task ON memory_items (task_id)");
    }
    if (version < 17) {
      // Each workbench owns one dedicated conversation. Existing workbenches get
      // a session lazily on first open, so no data backfill is required.
      this.addColumnIfMissing("workbenches", "chat_session_id", "TEXT");
    }
    if (version < 18) {
      this.addColumnIfMissing("chat_sessions", "workspace_dir", "TEXT");
      this.addColumnIfMissing("chat_sessions", "automation_id", "TEXT");
      this.addColumnIfMissing("monitors", "workspace_dir", "TEXT");
      this.addColumnIfMissing("schedules", "name", "TEXT");
      this.addColumnIfMissing("schedules", "group_name", "TEXT");
      this.addColumnIfMissing("schedules", "tools_json", "TEXT");
      this.addColumnIfMissing("schedules", "output_json", "TEXT");
      this.addColumnIfMissing("schedules", "workspace_dir", "TEXT");
      this.addColumnIfMissing("workbenches", "workspace_dir", "TEXT");
      this.addColumnIfMissing("tasks", "workspace_dir", "TEXT");
      this.addColumnIfMissing("chat_messages", "references_json", "TEXT");
      this.addColumnIfMissing("chat_messages", "task_card_json", "TEXT");
      this.addColumnIfMissing("outbox", "read_at", "TEXT");
      this.handle.exec(`
        CREATE TABLE IF NOT EXISTS custom_skills (
          id               TEXT PRIMARY KEY,
          name             TEXT NOT NULL,
          summary          TEXT NOT NULL,
          instructions     TEXT NOT NULL,
          prompt_template  TEXT,
          scenario_ids_json TEXT NOT NULL DEFAULT '[]',
          tools_json       TEXT NOT NULL DEFAULT '[]',
          enabled          INTEGER NOT NULL DEFAULT 1,
          origin           TEXT NOT NULL DEFAULT 'manual',
          usage_count      INTEGER NOT NULL DEFAULT 0,
          created_at       TEXT NOT NULL,
          updated_at       TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agent_playbooks (
          id          TEXT PRIMARY KEY,
          plugin_id   TEXT NOT NULL,
          title       TEXT NOT NULL,
          symptom     TEXT NOT NULL,
          guidance    TEXT NOT NULL,
          enabled     INTEGER NOT NULL DEFAULT 1,
          hit_count   INTEGER NOT NULL DEFAULT 0,
          created_at  TEXT NOT NULL,
          updated_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS agent_playbooks_plugin ON agent_playbooks (plugin_id, enabled);
        CREATE TABLE IF NOT EXISTS internal_proposals (
          id                  TEXT PRIMARY KEY,
          kind                TEXT NOT NULL,
          status              TEXT NOT NULL DEFAULT 'pending',
          title               TEXT NOT NULL,
          summary             TEXT NOT NULL,
          evidence_json       TEXT NOT NULL DEFAULT '[]',
          payload_json        TEXT NOT NULL DEFAULT '{}',
          backtest_json       TEXT,
          applied_resource_id TEXT,
          created_at          TEXT NOT NULL,
          resolved_at         TEXT
        );
        CREATE INDEX IF NOT EXISTS internal_proposals_status ON internal_proposals (status, created_at DESC);
        CREATE TABLE IF NOT EXISTS evolution_commits (
          id                 TEXT PRIMARY KEY,
          proposal_id        TEXT NOT NULL,
          title              TEXT NOT NULL,
          commit_sha         TEXT,
          pre_merge_sha      TEXT,
          files_changed_json TEXT NOT NULL DEFAULT '[]',
          status             TEXT NOT NULL DEFAULT 'applied',
          created_at         TEXT NOT NULL,
          reverted_at        TEXT
        );
      `);
    }
    if (version < 19) {
      this.addColumnIfMissing("chat_messages", "bookmarked", "INTEGER NOT NULL DEFAULT 0");
      this.addColumnIfMissing("chat_messages", "bookmarked_at", "TEXT");
      this.handle.exec("CREATE INDEX IF NOT EXISTS chat_bookmarked ON chat_messages (bookmarked, bookmarked_at DESC)");
    }
    if (version < 20) {
      this.handle.exec(`
        CREATE TABLE IF NOT EXISTS activity_logs (
          id            TEXT PRIMARY KEY,
          kind          TEXT NOT NULL,
          source        TEXT NOT NULL,
          title         TEXT NOT NULL,
          summary       TEXT,
          target_ref    TEXT,
          url           TEXT,
          dedupe_key    TEXT NOT NULL UNIQUE,
          occurred_at   TEXT NOT NULL,
          metadata_json TEXT
        );
        CREATE INDEX IF NOT EXISTS activity_logs_occurred ON activity_logs (occurred_at DESC);
CREATE INDEX IF NOT EXISTS activity_logs_kind_target ON activity_logs (kind, target_ref, occurred_at DESC);
      `);
    }
    if (version < 21) {
      // Branch a conversation from any message: the new session remembers where
      // it forked from so the UI can show lineage, while messages are copied.
      this.addColumnIfMissing("chat_sessions", "parent_session_id", "TEXT");
      this.addColumnIfMissing("chat_sessions", "forked_from_message_id", "TEXT");
      this.addColumnIfMissing("chat_sessions", "forked_from_title", "TEXT");
      this.addColumnIfMissing("chat_sessions", "forked_at", "TEXT");
      this.handle.exec(
        "CREATE INDEX IF NOT EXISTS chat_sessions_parent ON chat_sessions (parent_session_id, created_at DESC)",
      );
    }
    if (version < 22) {
      this.handle.exec(
        "CREATE INDEX IF NOT EXISTS activity_logs_kind_target ON activity_logs (kind, target_ref, occurred_at DESC)",
      );
    }
    // Additive, backward-compatible column for full historical task config snapshots (v1.0.4).
    this.addColumnIfMissing("intent_history", "snapshot_json", "TEXT");
    // Per-session API connection binding so different sessions & nodes can use distinct APIs (v1.0.4).
    this.addColumnIfMissing("chat_sessions", "api_connection_id", "TEXT");
    if (version < 25) {
      // Keep a branch scoped even after an intermediate parent or the workbench
      // is deleted. Only backfill proven ancestry. UNION terminates on cycles.
      this.addColumnIfMissing("chat_sessions", "fork_workbench_id", "TEXT");
      this.handle.exec(`
        WITH RECURSIVE owners(session, owner) AS (
          SELECT chat_session_id, id FROM workbenches WHERE chat_session_id IS NOT NULL
          UNION
          SELECT c.id, o.owner FROM chat_sessions c JOIN owners o ON c.parent_session_id = o.session
        )
        UPDATE chat_sessions AS branch
           SET fork_workbench_id = (SELECT owner FROM owners WHERE session = branch.id)
         WHERE parent_session_id IS NOT NULL AND fork_workbench_id IS NULL
           AND id IN (SELECT session FROM owners);
      `);
    }
    if (version < 27) this.addColumnIfMissing("workbenches", "plugin_ids_json", "TEXT");
    // Backend registry of all 50 pet animation usage scenarios and motion generation prompts (v1.0.4).
    this.handle.exec(`
      CREATE TABLE IF NOT EXISTS pet_animation_scenes (
        id             TEXT PRIMARY KEY,
        scene_no       INTEGER NOT NULL,
        name           TEXT NOT NULL,
        category       TEXT NOT NULL,
        usage_scenario TEXT NOT NULL,
        one_line       TEXT NOT NULL DEFAULT '',
        motion_prompt  TEXT NOT NULL,
        seconds        REAL NOT NULL DEFAULT 4,
        is_loop        INTEGER NOT NULL DEFAULT 0,
        default_webm   TEXT,
        updated_at     TEXT NOT NULL
      );
    `);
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
    if (this.txDepth > 0) {
      const sp = `sp_${this.txDepth}`;
      this.txDepth += 1;
      this.handle.exec(`SAVEPOINT ${sp}`);
      try {
        const result = fn();
        this.handle.exec(`RELEASE SAVEPOINT ${sp}`);
        return result;
      } catch (error) {
        try {
          this.handle.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
          this.handle.exec(`RELEASE SAVEPOINT ${sp}`);
        } catch {
          // keep the original error
        }
        throw error;
      } finally {
        this.txDepth -= 1;
      }
    }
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
        // preserve original error even if SQLite already aborted the transaction
      }
      throw error;
    } finally {
      this.txDepth = 0;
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
