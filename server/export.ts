import type { Store } from "./store.js";

export interface ExportOptions {
  monitorId?: string;
  scheduleId?: string;
  days?: number;
  /** Only results the user starred. */
  bookmarkedOnly?: boolean;
  now?: Date;
}

export interface ExportResult {
  markdown: string;
  json: string;
  count: number;
  generatedAt: string;
  /** Local calendar day used for the download filename and headings. */
  dateStamp: string;
  rangeDays: number;
}

/** Local (not UTC) calendar day so exports match what the user sees in the UI. */
export function localDay(value: string | null | undefined): string {
  if (!value) return "unknown";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "unknown";
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

interface ExportRow {
  id: string;
  title: string;
  url: string;
  status: string;
  summary: string | null;
  cancel_reason: string | null;
  finished_at: string | null;
  source_name: string;
  monitor_id: string | null;
  monitor_name: string | null;
  trigger_kind: string | null;
  origin_chat_session_id: string | null;
  schedule_id: string | null;
  event_id: string | null;
  provenance_tags_json: string | null;
}

const TRIGGER_LABELS: Record<string, string> = {
  monitor: "关注任务触发",
  inbox_route: "收件箱分派",
  chat_oneoff: "对话派发",
  schedule: "定时计划触发",
  manual: "手动创建",
};

function parseTags(raw: string | null): string[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const tags = parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    return tags.length ? tags : undefined;
  } catch {
    return undefined;
  }
}

function statusLabel(status: string): string {
  return status === "done" ? "已完成" : status === "cancelled" ? "已跳过" : status;
}

/**
 * Export finished results as a readable Markdown digest and a machine-friendly
 * JSON document. Only stored summaries are exported — never prompts or traces.
 */
export function buildExport(store: Store, options: ExportOptions = {}): ExportResult {
  const rawNow = options.now ?? new Date();
  const now = Number.isFinite(rawNow.getTime()) ? rawNow : new Date();
  const rawDays = Number(options.days ?? 30);
  const days = Number.isFinite(rawDays) && rawDays > 0 ? Math.max(1, Math.min(365, Math.floor(rawDays))) : 30;
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  const generatedAt = now.toISOString();

  const params: unknown[] = [cutoff];
  let monitorClause = "";
  if (options.monitorId) {
    monitorClause = "AND t.monitor_id = ?";
    params.push(options.monitorId);
  } else if (options.scheduleId) {
    monitorClause = "AND t.schedule_id = ?";
    params.push(options.scheduleId);
  }
  const bookmarkClause = options.bookmarkedOnly ? "AND t.bookmarked = 1" : "";
  const monitor = options.monitorId ? store.getMonitor(options.monitorId) : undefined;
  const schedule = options.scheduleId ? store.getSchedule(options.scheduleId) : undefined;

  const rows = store.db.all<ExportRow>(
    `SELECT t.id, t.title, t.url, t.status, t.summary, t.cancel_reason, t.finished_at,
            t.source_name, t.monitor_id, m.name AS monitor_name,
            t.trigger_kind, t.origin_chat_session_id, t.schedule_id, t.event_id, t.provenance_tags_json
       FROM tasks t
       LEFT JOIN monitors m ON m.id = t.monitor_id
      WHERE t.status IN ('done', 'cancelled') AND t.finished_at >= ? ${monitorClause} ${bookmarkClause}
      ORDER BY t.finished_at DESC`,
    ...params,
  );

  const items = rows.map((row) => ({
    id: row.id,
    title: row.title,
    url: row.url,
    status: row.status === "done" ? "done" : "cancelled",
    summary: row.summary ?? undefined,
    skipReason: row.cancel_reason ?? undefined,
    source: row.source_name,
    monitor: row.monitor_name ?? undefined,
    monitorId: row.monitor_id ?? undefined,
    triggerKind: row.trigger_kind ?? undefined,
    originChatSessionId: row.origin_chat_session_id ?? undefined,
    scheduleId: row.schedule_id ?? undefined,
    eventId: row.event_id ?? undefined,
    provenanceTags: parseTags(row.provenance_tags_json),
    finishedAt: row.finished_at,
  }));

  const header = [
    "# Heron 结果导出",
    "",
    `生成时间：${generatedAt}`,
    `范围：最近 ${days} 天${monitor ? ` · 关注任务：${monitor.name}` : schedule ? ` · 定时任务：${schedule.name || schedule.instruction.slice(0, 32)}` : ""}${options.bookmarkedOnly ? " · 仅收藏" : ""}`,
    `条数：${items.length}`,
    "",
  ];

  const byDay = new Map<string, typeof items>();
  for (const item of items) {
    const day = localDay(item.finishedAt);
    const bucket = byDay.get(day) ?? [];
    bucket.push(item);
    byDay.set(day, bucket);
  }

  const body: string[] = [];
  for (const [day, bucket] of byDay) {
    body.push(`## ${day}`, "");
    for (const item of bucket) {
      body.push(`### ${item.title}`, "");
      body.push(`- 状态：${statusLabel(item.status)}`);
      body.push(`- 来源：${item.source}${item.monitor ? ` · ${item.monitor}` : ""}`);
      const provParts: string[] = [];
      if (item.triggerKind) provParts.push(TRIGGER_LABELS[item.triggerKind] ?? item.triggerKind);
      if (item.provenanceTags?.length) provParts.push(item.provenanceTags.join(", "));
      if (provParts.length) body.push(`- 溯源：${provParts.join(" · ")}`);
      if (item.url) body.push(`- 链接：${item.url}`);
      if (item.finishedAt) body.push(`- 完成时间：${item.finishedAt}`);
      body.push("");
      if (item.summary) body.push(item.summary, "");
      if (item.skipReason) body.push(`> 跳过原因：${item.skipReason}`, "");
    }
  }

  const markdown = `${[...header, ...body].join("\n").trimEnd()}\n`;
  const json = JSON.stringify(
    {
      generatedAt,
      rangeDays: days,
      monitor: monitor ? { id: monitor.id, name: monitor.name } : undefined,
      bookmarkedOnly: Boolean(options.bookmarkedOnly),
      count: items.length,
      items,
    },
    null,
    2,
  );

  return { markdown, json, count: items.length, generatedAt, dateStamp: localDay(generatedAt), rangeDays: days };
}
