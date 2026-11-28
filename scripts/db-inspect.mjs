/**
 * Read-only diagnostic dump for a local AlwaysOn database.
 *
 *   node scripts/db-inspect.mjs            # uses ./data/alwayson.db
 *   DATA_DIR=./data-demo node scripts/db-inspect.mjs
 */
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const dir = process.env.DATA_DIR || path.resolve("data");
const db = new DatabaseSync(path.join(dir, "alwayson.db"));

const out = (label, rows) => {
  console.log(`\n== ${label} ==`);
  if (!rows.length) {
    console.log("(none)");
    return;
  }
  for (const row of rows) console.log(JSON.stringify(row));
};

out(
  "monitors",
  db
    .prepare("SELECT id, name, enabled, volume_json, output_json, last_batch_at FROM monitors")
    .all(),
);

out(
  "tasks by status",
  db.prepare("SELECT monitor_id, status, COUNT(*) AS n FROM tasks GROUP BY monitor_id, status").all(),
);

out(
  "recent tasks",
  db
    .prepare(
      "SELECT monitor_id, status, cancel_reason, substr(title, 1, 60) AS title, created_at, finished_at FROM tasks ORDER BY created_at DESC LIMIT 10",
    )
    .all(),
);

out("pending items", db.prepare("SELECT monitor_id, COUNT(*) AS n FROM pending_items GROUP BY monitor_id").all());

out("timers", db.prepare("SELECT kind, key, fire_at, interval_ms, status FROM timers WHERE status = 'active'").all());

out("events", db.prepare("SELECT status, COUNT(*) AS n FROM events GROUP BY status").all());

out("outbox", db.prepare("SELECT status, COUNT(*) AS n FROM outbox GROUP BY status").all());
