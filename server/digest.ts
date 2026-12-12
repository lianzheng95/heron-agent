import type { Store } from "./store.js";
import type { TaskTriggerKind } from "./types.js";
import { localDay } from "./export.js";
import { activityKindLabel, journalFileForDate, listActivities, type ActivityEntry } from "./activity-journal.js";

export interface DigestItem {
  id: string;
  title: string;
  status: "done" | "cancelled";
  summary?: string;
  skipReason?: string;
  monitorId?: string;
  monitor?: string;
  source: string;
  triggerKind?: TaskTriggerKind;
  originChatSessionId?: string;
  scheduleId?: string;
  eventId?: string;
  provenanceTags?: string[];
  bookmarked?: boolean;
  finishedAt?: string;
  url: string;
}

export interface Digest {
  date: string;
  generatedAt: string;
  done: number;
  cancelled: number;
  bookmarked: number;
  monitorCount: number;
  activityCount: number;
  journalPath: string;
  items: DigestItem[];
  activities: ActivityEntry[];
  markdown: string;
}

interface DigestRow {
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
  bookmarked: number | null;
}

function parseTags(raw: string | null | undefined): string[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length ? parsed.map(String) : undefined;
  } catch {
    return undefined;
  }
}

function firstSentence(text: string | null | undefined, max = 120): string {
  if (!text) return "";
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}…`;
}

/** One day of results condensed into a short, readable summary. */
export function buildDigest(store: Store, options: { date?: string; monitorId?: string; now?: Date } = {}): Digest {
  const now = options.now && Number.isFinite(options.now.getTime()) ? options.now : new Date();
  const date = (options.date ?? localDay(now.toISOString())).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new Error("日期格式应为 YYYY-MM-DD");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const start = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (
    Number.isNaN(start.getTime()) ||
    start.getFullYear() !== year ||
    start.getMonth() !== month - 1 ||
    start.getDate() !== day
  ) {
    throw new Error("日期无效，请提供合法的 YYYY-MM-DD 日期");
  }
  const end = new Date(year, month - 1, day + 1, 0, 0, 0, 0);

  const monitorClause = options.monitorId ? " AND t.monitor_id = ?" : "";
  const params: unknown[] = [start.toISOString(), end.toISOString()];
  if (options.monitorId) params.push(options.monitorId);

  const rows = store.db.all<DigestRow>(
    `SELECT t.id, t.title, t.url, t.status, t.summary, t.cancel_reason, t.finished_at,
            t.source_name, t.monitor_id, m.name AS monitor_name, t.trigger_kind,
            t.origin_chat_session_id, t.schedule_id, t.event_id, t.provenance_tags_json, t.bookmarked
       FROM tasks t
       LEFT JOIN monitors m ON m.id = t.monitor_id
      WHERE t.status IN ('done', 'cancelled')
        AND t.finished_at >= ? AND t.finished_at < ?${monitorClause}
      ORDER BY t.finished_at ASC`,
    ...params,
  );

  const items: DigestItem[] = rows.map((row) => ({
    id: row.id,
    title: row.title,
    status: row.status === "done" ? "done" : "cancelled",
    summary: row.summary ? firstSentence(row.summary) : undefined,
    skipReason: row.cancel_reason ?? undefined,
    monitorId: row.monitor_id ?? undefined,
    monitor: row.monitor_name ?? undefined,
    source: row.source_name,
    triggerKind: (row.trigger_kind ?? undefined) as TaskTriggerKind | undefined,
    originChatSessionId: row.origin_chat_session_id ?? undefined,
    scheduleId: row.schedule_id ?? undefined,
    eventId: row.event_id ?? undefined,
    provenanceTags: parseTags(row.provenance_tags_json),
    bookmarked: Boolean(row.bookmarked),
    finishedAt: row.finished_at ?? undefined,
    url: row.url,
  }));

  const done = items.filter((item) => item.status === "done").length;
  const cancelled = items.length - done;
  const bookmarked = items.filter((item) => item.bookmarked).length;
  const byMonitor = new Map<string, DigestItem[]>();
  for (const item of items) {
    const key = item.monitor ?? item.source;
    const bucket = byMonitor.get(key) ?? [];
    bucket.push(item);
    byMonitor.set(key, bucket);
  }

  const activities = listActivities(store, { date, limit: 60 });
  const journalPath = journalFileForDate(store, date);

  const dayLabel = start.toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: longWeekday() });
  const lines = [
    `# 今日摘要 · ${dayLabel}`,
    "",
    `完成 ${done} 条 · 跳过 ${cancelled} 条 · 涉及 ${byMonitor.size} 个关注任务 · 个人工作足迹 ${activities.length} 条${bookmarked ? ` · 收藏 ${bookmarked} 条` : ""}`,
    "",
  ];
  if (!items.length && !activities.length) {
    lines.push("今天还没有结果或工作足迹。任务与动态感知在后台运行中，有新内容会自动出现在这里。", "");
  }
  if (activities.length > 0) {
    lines.push("## 个人工作足迹（飞书文档 / 协同 / 工作区）", "");
    for (const act of activities) {
      const time = new Date(act.occurredAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
      const tail = act.summary ? ` — ${firstSentence(act.summary, 110)}` : "";
      lines.push(`- \`${time}\` [${activityKindLabel(act.kind)} · ${act.source}] **${act.title}**${tail}`);
    }
    lines.push("");
  }
  for (const [monitor, bucket] of byMonitor) {
    lines.push(`## ${monitor}`, "");
    for (const item of bucket) {
      const tail = item.status === "done" ? item.summary : item.skipReason;
      const flag = item.status === "done" ? "完成" : "跳过";
      lines.push(`- [${flag}] ${item.bookmarked ? "★ " : ""}**${item.title}**${tail ? ` — ${tail}` : ""}`);
    }
    lines.push("");
  }

  return {
    date,
    generatedAt: now.toISOString(),
    done,
    cancelled,
    bookmarked,
    monitorCount: byMonitor.size,
    activityCount: activities.length,
    journalPath,
    items,
    activities,
    markdown: `${lines.join("\n").trimEnd()}\n`,
  };
}

function longWeekday(): "long" {
  return "long";
}
