import type { Store } from "./store.js";
import { localDay } from "./export.js";

export interface DigestItem {
  id: string;
  title: string;
  status: "done" | "cancelled";
  summary?: string;
  skipReason?: string;
  monitor?: string;
  source: string;
  finishedAt?: string;
  url: string;
}

export interface Digest {
  date: string;
  generatedAt: string;
  done: number;
  cancelled: number;
  monitorCount: number;
  items: DigestItem[];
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
  monitor_name: string | null;
}

function firstSentence(text: string | null | undefined, max = 120): string {
  if (!text) return "";
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}…`;
}

/** One day of results condensed into a short, readable summary. */
export function buildDigest(store: Store, options: { date?: string; now?: Date } = {}): Digest {
  const now = options.now ?? new Date();
  const date = options.date ?? localDay(now.toISOString());
  const start = new Date(`${date}T00:00:00`);
  if (Number.isNaN(start.getTime())) throw new Error("日期格式应为 YYYY-MM-DD");
  const end = new Date(start.getTime() + 86_400_000);

  const rows = store.db.all<DigestRow>(
    `SELECT t.id, t.title, t.url, t.status, t.summary, t.cancel_reason, t.finished_at,
            t.source_name, m.name AS monitor_name
       FROM tasks t
       LEFT JOIN monitors m ON m.id = t.monitor_id
      WHERE t.status IN ('done', 'cancelled')
        AND t.finished_at >= ? AND t.finished_at < ?
      ORDER BY t.finished_at ASC`,
    start.toISOString(),
    end.toISOString(),
  );

  const items: DigestItem[] = rows.map((row) => ({
    id: row.id,
    title: row.title,
    status: row.status === "done" ? "done" : "cancelled",
    summary: row.summary ? firstSentence(row.summary) : undefined,
    skipReason: row.cancel_reason ?? undefined,
    monitor: row.monitor_name ?? undefined,
    source: row.source_name,
    finishedAt: row.finished_at ?? undefined,
    url: row.url,
  }));

  const done = items.filter((item) => item.status === "done").length;
  const cancelled = items.length - done;
  const byMonitor = new Map<string, DigestItem[]>();
  for (const item of items) {
    const key = item.monitor ?? item.source;
    const bucket = byMonitor.get(key) ?? [];
    bucket.push(item);
    byMonitor.set(key, bucket);
  }

  const dayLabel = start.toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: "long" });
  const lines = [
    `# 今日摘要 · ${dayLabel}`,
    "",
    `完成 ${done} 条 · 跳过 ${cancelled} 条 · 涉及 ${byMonitor.size} 个关注任务`,
    "",
  ];
  if (!items.length) {
    lines.push("今天还没有结果。任务在后台跑着，有新内容会出现在这里。", "");
  }
  for (const [monitor, bucket] of byMonitor) {
    lines.push(`## ${monitor}`, "");
    for (const item of bucket) {
      const tail = item.status === "done" ? item.summary : item.skipReason;
      const flag = item.status === "done" ? "完成" : "跳过";
      lines.push(`- [${flag}] **${item.title}**${tail ? ` — ${tail}` : ""}`);
    }
    lines.push("");
  }

  return {
    date,
    generatedAt: now.toISOString(),
    done,
    cancelled,
    monitorCount: byMonitor.size,
    items,
    markdown: `${lines.join("\n").trimEnd()}\n`,
  };
}
