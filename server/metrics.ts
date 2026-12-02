import type { SystemStatus } from "./types.js";

function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function gauge(name: string, help: string, value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `# HELP ${name} ${help}\n# TYPE ${name} gauge\n${name} ${safe}`;
}

/** Prometheus text exposition: enough for a local dashboard or `curl | grep`. */
export function renderMetrics(status: SystemStatus): string {
  const schema = Number.isFinite(status.db.schemaVersion) ? status.db.schemaVersion : 0;
  const lines = [
    `# HELP alwayson_build_info Build and schema version.\n# TYPE alwayson_build_info gauge\nalwayson_build_info{version="${escapeLabel(String(status.version ?? ""))}",schema="${schema}"} 1`,
    gauge("alwayson_uptime_seconds", "Process uptime in seconds.", status.uptimeSec),
    gauge("alwayson_queue_queued", "Task Items waiting for a worker.", status.queue.queued),
    gauge("alwayson_queue_running", "Task Items currently leased by a worker.", status.queue.running),
    gauge("alwayson_queue_failed_last_hour", "Failed Task Items in the last hour.", status.queue.failedLastHour),
    gauge("alwayson_timers_active", "Active durable timers.", status.timers.active),
    gauge("alwayson_events_total", "Events stored in the inbox.", status.events.total),
    gauge("alwayson_events_pending", "Events not yet routed to a Task Item.", status.events.pending),
    gauge("alwayson_outbox_draft", "Outbox messages waiting to be delivered.", status.outbox.draft),
    gauge("alwayson_outbox_pending_approval", "Outbox messages parked for human approval.", status.outbox.pendingApproval),
    gauge("alwayson_outbox_sent_last_hour", "Outbox messages delivered in the last hour.", status.outbox.sentLastHour),
    gauge("alwayson_runs_last_hour", "Model runs started in the last hour.", status.runs.lastHour),
    gauge("alwayson_cost_last_hour_usd", "Model spend in the last hour (USD).", status.runs.costLastHourUsd),
    gauge("alwayson_tool_calls_last_hour", "Tool Gateway calls in the last hour.", status.toolCalls.lastHour),
    gauge("alwayson_tool_calls_denied_last_hour", "Tool Gateway calls rejected by the capability bundle.", status.toolCalls.deniedLastHour),
    gauge("alwayson_db_size_bytes", "SQLite database size in bytes.", status.db.sizeBytes),
    gauge("alwayson_leases_active", "Running tasks holding a lease.", status.leases.length),
  ];
  return `${lines.join("\n\n")}\n`;
}
