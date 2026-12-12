import type { Store } from "./store.js";
import type { TaskTriggerKind } from "./types.js";
import { localDay } from "./export.js";
import { activityKindLabel, listActivities, type ActivityEntry } from "./activity-journal.js";

export interface WeeklyItem {
  id: string;
  title: string;
  status: "done" | "cancelled";
  summary?: string;
  bookmarked: boolean;
  finishedAt?: string;
  monitorId?: string;
  monitor?: string;
  sourceName?: string;
  url?: string;
  triggerKind?: TaskTriggerKind;
  originChatSessionId?: string;
  scheduleId?: string;
  eventId?: string;
  provenanceTags?: string[];
}

export interface WeeklyMonitorGroup {
  monitorId?: string;
  name: string;
  done: number;
  cancelled: number;
  bookmarked: number;
  items: WeeklyItem[];
}

export interface WeekDayPoint {
  date: string;
  label: string;
  done: number;
  cancelled: number;
}

export interface WeekPoint {
  start: string;
  end: string;
  label: string;
  done: number;
  cancelled: number;
}

export interface SourceSplit {
  label: string;
  done: number;
  cancelled: number;
}

export interface WeeklyReport {
  start: string;
  end: string;
  generatedAt: string;
  done: number;
  cancelled: number;
  bookmarked: number;
  monitorCount: number;
  activityCount: number;
  activities: ActivityEntry[];
  costUsd: number;
  groups: WeeklyMonitorGroup[];
  /** Done/cancelled split by source kind (arXiv / RSS / alerts…). */
  sources: SourceSplit[];
  /** Mon..Sun breakdown for this reported week. */
  daily: WeekDayPoint[];
  trend: string;
  /** Oldest first, for a small 4-week bar chart. */
  series: WeekPoint[];
  markdown: string;
  json: string;
}

/** Human bucket for a source type, so the weekly split stays short. */
export function sourceLabel(type: string, name: string): string {
  if (type === "arxiv") return "arXiv";
  if (type === "rss") return "RSS";
  if (type === "calendar") return "日历";
  if (type === "github") return "GitHub";
  if (type === "hackernews") return "Hacker News";
  if (type === "huggingface") return "Hugging Face";
  if (type === "obsidian") return "本地知识库";
  if (type === "youtube") return "YouTube";
  if (type === "reddit") return "Reddit";
  if (type === "notion") return "Notion";
  if (type === "mail_archive") return "邮件归档";
  if (type === "weather") return "天气预报";
  if (type === "v2ex") return "V2EX";
  if (type === "todoist") return "Todoist";
  if (type === "finance_fx") return "汇率行情";
  if (type === "amap") return "高德地图";
  if (type === "imap_mail") return "IMAP 邮箱";
  if (type === "dingtalk_app") return "钉钉";
  if (type === "wecom_app") return "企业微信";
  if (type === "telegram") return "Telegram";
  if (type === "slack_app") return "Slack";
  if (type === "ticktick") return "滴答清单";
  if (type === "yuque") return "语雀";
  if (type === "linear") return "Linear";
  if (type === "raindrop") return "Raindrop 书签";
  if (type === "readwise") return "Readwise 阅读";
  if (type === "caldav") return "CalDAV 日历";
  if (type === "npm_pypi") return "开源包与漏洞";
  if (type === "uptime") return "站点巡检";
  if (type === "gitlab") return "GitLab";
  if (type === "sentry") return "Sentry 异常";
  if (type === "jira") return "Jira 工单";
  if (type === "podcast") return "播客";
  if (type === "scholar_feeds") return "学术论文";
  if (type === "personal_finance") return "个人账单";
  if (type === "apple_health") return "Apple 健康";
  if (type === "steam") return "Steam 游戏";
  if (type === "webpage_diff") return "网页变更";
  if (type === "wechat") return "微信归档";
  if (type === "alipay") return "支付宝账单";
  if (type === "rail12306") return "铁路 12306";
  if (type === "flight_hotel") return "机票 / 酒店";
  if (type === "meituan") return "美团外卖";
  if (type === "dianping") return "大众点评";
  if (type === "jd") return "京东";
  if (type === "taobao") return "淘宝";
  if (type === "boss") return "BOSS直聘";
  if (type === "maimai") return "脉脉";
  if (type === "jobs_feed") return "公开职位源";
  if (type === "digest") return "摘要";
  if (["webhook", "feishu", "slack", "email", "wecom", "dingtalk", "ruliu"].includes(type)) return "告警 / 推送";
  return name;
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "are", "was", "were", "have", "has", "not",
  "you", "your", "its", "into", "over", "via", "using", "towards", "toward", "about", "than", "can",
  "above", "more", "after", "before", "between", "during", "without", "within", "their", "there",
  "which", "while", "where", "when", "what", "will", "would", "should", "could", "been", "being", "also",
  "does", "under", "such", "each", "other", "these", "those", "some", "only", "just", "very", "make",
  "made", "many", "most", "much", "them", "then", "thus", "here", "however", "therefore", "based",
]);

function tokens(title: string): string[] {
  const out: string[] = [];
  for (const word of title.toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) ?? []) {
    if (!STOP_WORDS.has(word)) out.push(word);
  }
  for (const run of title.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let index = 0; index + 2 <= run.length; index += 1) out.push(run.slice(index, index + 2));
  }
  return out;
}

function topTheme(titles: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const title of titles) {
    for (const token of new Set(tokens(title))) counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))[0];
  return best && best[1] >= 2 ? best[0] : undefined;
}

/** One sentence comparing the reported week with the week before. */
export function buildTrend(
  current: { done: number; cancelled: number; bookmarked: number; monitors: string[]; titles: string[] },
  previous: { done: number; cancelled: number; monitors: string[] },
): string {
  const parts: string[] = [];
  if (!current.done && !current.cancelled && !previous.done) {
    return "该周和前一周都没有结果，暂时没有趋势。";
  }
  if (!previous.done && !previous.cancelled) {
    parts.push(`该周完成 ${current.done} 条（前一周没有结果）`);
  } else {
    const delta = current.done - previous.done;
    parts.push(
      `该周完成 ${current.done} 条，${
        delta > 0 ? `比前一周多 ${delta} 条` : delta < 0 ? `比前一周少 ${-delta} 条` : "与前一周持平"
      }`,
    );
  }
  const newMonitors = current.monitors.filter((name) => !previous.monitors.includes(name));
  if (newMonitors.length) parts.push(`新涉及：${newMonitors.slice(0, 2).join("、")}`);
  if (current.bookmarked > 0) parts.push(`收藏 ${current.bookmarked} 条`);
  const theme = topTheme(current.titles);
  if (theme) parts.push(`高频主题：${theme}`);
  return `${parts.join("；")}。`;
}

interface WeeklyRow {
  id: string;
  title: string;
  url: string;
  status: string;
  summary: string | null;
  bookmarked: number | null;
  finished_at: string | null;
  monitor_id: string | null;
  monitor_name: string | null;
  source_name: string;
  source_type: string;
  trigger_kind: string | null;
  origin_chat_session_id: string | null;
  schedule_id: string | null;
  event_id: string | null;
  provenance_tags_json: string | null;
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

/** Local Monday 00:00 of the week that ends yesterday (i.e. last week). */
export function lastWeekRange(now = new Date()): { start: Date; end: Date } {
  return weekRange(now, 1);
}

/** weeksAgo = 1 → last full week; 0 → the current week so far. */
export function weekRange(now = new Date(), weeksAgo = 1): { start: Date; end: Date } {
  const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
  const safeAgo = Number.isFinite(weeksAgo) && weeksAgo >= 0 ? Math.min(52, Math.floor(weeksAgo)) : 1;
  const mondayOffset = (safeNow.getDay() + 6) % 7; // Monday = 0
  const thisMonday = new Date(safeNow.getFullYear(), safeNow.getMonth(), safeNow.getDate() - mondayOffset);
  const end = new Date(thisMonday);
  end.setDate(end.getDate() - (safeAgo - 1) * 7);
  const start = new Date(end);
  start.setDate(start.getDate() - 7);
  return { start, end };
}

function oneLine(text: string | null | undefined, max = 100): string {
  if (!text) return "";
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function weekRows(store: Store, start: Date, end: Date, monitorId?: string): WeeklyRow[] {
  const monitorClause = monitorId ? " AND t.monitor_id = ?" : "";
  const params: unknown[] = [start.toISOString(), end.toISOString()];
  if (monitorId) params.push(monitorId);
  return store.db.all<WeeklyRow>(
    `SELECT t.id, t.title, t.url, t.status, t.summary, t.bookmarked, t.finished_at,
            t.monitor_id, t.source_name, COALESCE(s.type, 'unknown') AS source_type, m.name AS monitor_name,
            t.trigger_kind, t.origin_chat_session_id, t.schedule_id, t.event_id, t.provenance_tags_json
       FROM tasks t
       LEFT JOIN monitors m ON m.id = t.monitor_id
       LEFT JOIN sources s ON s.id = t.source_id
      WHERE t.status IN ('done', 'cancelled')
        AND t.finished_at >= ? AND t.finished_at < ?${monitorClause}
      ORDER BY t.finished_at DESC`,
    ...params,
  );
}

/** Weekly counts for the last N weeks including the current (partial) week. */
export function buildWeeklySeries(store: Store, now = new Date(), weeks = 4, monitorId?: string): WeekPoint[] {
  const safeWeeks = Number.isFinite(weeks) ? Math.min(52, Math.max(1, Math.floor(weeks))) : 4;
  const points: WeekPoint[] = [];
  for (let offset = safeWeeks - 1; offset >= 0; offset -= 1) {
    const { start, end } = weekRange(now, offset);
    const rows = weekRows(store, start, end, monitorId);
    points.push({
      start: localDay(start.toISOString()),
      end: localDay(new Date(end.getTime() - 1).toISOString()),
      label: offset === 0 ? "本周" : `${start.getMonth() + 1}/${start.getDate()}`,
      done: rows.filter((row) => row.status === "done").length,
      cancelled: rows.filter((row) => row.status !== "done").length,
    });
  }
  return points;
}

const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const;

export function buildWeeklyReport(
  store: Store,
  now = new Date(),
  weeksAgo = 1,
  options: { monitorId?: string } = {},
): WeeklyReport {
  const { start, end } = weekRange(now, weeksAgo);
  const rows = weekRows(store, start, end, options.monitorId);

  const dailyBuckets = new Map<string, WeekDayPoint>();
  for (let offset = 0; offset < 7; offset += 1) {
    const dayDate = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset);
    const key = localDay(dayDate.toISOString());
    dailyBuckets.set(key, { date: key, label: WEEKDAY_LABELS[offset], done: 0, cancelled: 0 });
  }
  for (const row of rows) {
    if (!row.finished_at) continue;
    const bucket = dailyBuckets.get(localDay(row.finished_at));
    if (!bucket) continue;
    if (row.status === "done") bucket.done += 1;
    else bucket.cancelled += 1;
  }
  const daily = [...dailyBuckets.values()];

  const costRow = store.db.get<{ cost: number }>(
    `SELECT COALESCE(SUM(r.cost_usd), 0) AS cost
       FROM runs r
       LEFT JOIN tasks t ON t.id = r.task_id
      WHERE r.started_at >= ? AND r.started_at < ?${options.monitorId ? " AND t.monitor_id = ?" : ""}`,
    ...(options.monitorId ? [start.toISOString(), end.toISOString(), options.monitorId] : [start.toISOString(), end.toISOString()]),
  );
  const costUsd = Number(costRow?.cost ?? 0);

  const groups = new Map<string, WeeklyMonitorGroup>();
  let done = 0;
  let cancelled = 0;
  let bookmarked = 0;
  for (const row of rows) {
    const name = row.monitor_name ?? row.source_name;
    const group = groups.get(name) ?? {
      monitorId: row.monitor_id ?? undefined,
      name,
      done: 0,
      cancelled: 0,
      bookmarked: 0,
      items: [],
    };
    const item: WeeklyItem = {
      id: row.id,
      title: row.title,
      status: row.status === "done" ? "done" : "cancelled",
      summary: row.summary ? oneLine(row.summary) : undefined,
      bookmarked: Boolean(row.bookmarked),
      finishedAt: row.finished_at ?? undefined,
      monitorId: row.monitor_id ?? undefined,
      monitor: row.monitor_name ?? undefined,
      sourceName: row.source_name,
      url: row.url,
      triggerKind: (row.trigger_kind ?? undefined) as TaskTriggerKind | undefined,
      originChatSessionId: row.origin_chat_session_id ?? undefined,
      scheduleId: row.schedule_id ?? undefined,
      eventId: row.event_id ?? undefined,
      provenanceTags: parseTags(row.provenance_tags_json),
    };
    group.items.push(item);
    if (item.status === "done") group.done += 1;
    else group.cancelled += 1;
    if (item.bookmarked) group.bookmarked += 1;
    groups.set(name, group);
  }
  for (const row of rows) {
    if (row.status === "done") done += 1;
    else cancelled += 1;
    if (row.bookmarked) bookmarked += 1;
  }

  const ordered = [...groups.values()].sort((left, right) => right.done - left.done || left.name.localeCompare(right.name));

  const split = new Map<string, SourceSplit>();
  for (const row of rows) {
    const label = sourceLabel(row.source_type, row.source_name);
    const entry = split.get(label) ?? { label, done: 0, cancelled: 0 };
    if (row.status === "done") entry.done += 1;
    else entry.cancelled += 1;
    split.set(label, entry);
  }
  const sources = [...split.values()].sort((left, right) => right.done - left.done || left.label.localeCompare(right.label));

  const previousRange = weekRange(now, weeksAgo + 1);
  const previousRows = weekRows(store, previousRange.start, previousRange.end, options.monitorId);
  const trend = buildTrend(
    {
      done,
      cancelled,
      bookmarked,
      monitors: ordered.map((group) => group.name),
      titles: rows.filter((row) => row.status === "done").map((row) => row.title),
    },
    {
      done: previousRows.filter((row) => row.status === "done").length,
      cancelled: previousRows.filter((row) => row.status !== "done").length,
      monitors: [...new Set(previousRows.map((row) => row.monitor_name ?? row.source_name))],
    },
  );

  const activities = listActivities(store, {
    startIso: start.toISOString(),
    endIso: end.toISOString(),
    limit: 120,
  });

  const startDay = start.toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
  const endDay = new Date(end.getTime() - 86_400_000).toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
  const lines = [
    `# 周报 · ${startDay} – ${endDay}`,
    "",
    `完成 ${done} 条 · 跳过 ${cancelled} 条 · 关注任务 ${ordered.length} 个 · 个人工作足迹 ${activities.length} 条${bookmarked ? ` · 收藏 ${bookmarked} 条` : ""}${costUsd > 0 ? ` · 花费 $${costUsd.toFixed(4)}` : ""}`,
    "",
    `> 趋势：${trend}`,
    "",
    ...(sources.length
      ? [`**按来源**：${sources.map((source) => `${source.label} 完成 ${source.done}${source.cancelled ? ` · 跳过 ${source.cancelled}` : ""}`).join(" ｜ ")}`, ""]
      : []),
  ];
  if (!rows.length && !activities.length) lines.push("这一周没有结果或工作足迹。", "");
  if (activities.length > 0) {
    lines.push(`## 本周个人工作足迹（${activities.length} 条）`, "");
    for (const act of activities.slice(0, 25)) {
      const dayTag = localDay(act.occurredAt);
      lines.push(`- \`${dayTag}\` [${activityKindLabel(act.kind)} · ${act.source}] **${act.title}**${act.summary ? ` — ${act.summary.slice(0, 100)}` : ""}`);
    }
    lines.push("");
  }
  for (const group of ordered) {
    lines.push(`## ${group.name}（完成 ${group.done} · 跳过 ${group.cancelled}）`, "");
    for (const item of group.items.slice(0, 5)) {
      const tail = item.status === "done" ? item.summary : undefined;
      lines.push(`- ${item.bookmarked ? "★ " : ""}**${item.title}**${tail ? ` — ${tail}` : ""}`);
    }
    lines.push("");
  }

  const report: WeeklyReport = {
    start: localDay(start.toISOString()),
    end: localDay(new Date(end.getTime() - 1).toISOString()),
    generatedAt: now.toISOString(),
    done,
    cancelled,
    bookmarked,
    monitorCount: ordered.length,
    activityCount: activities.length,
    activities,
    costUsd: Number(costUsd.toFixed(6)),
    groups: ordered,
    sources,
    daily,
    trend,
    series: buildWeeklySeries(store, now, 4, options.monitorId),
    markdown: `${lines.join("\n").trimEnd()}\n`,
    json: "",
  };
  report.json = JSON.stringify(
    {
      start: report.start,
      end: report.end,
      generatedAt: report.generatedAt,
      done: report.done,
      cancelled: report.cancelled,
      bookmarked: report.bookmarked,
      monitorCount: report.monitorCount,
      costUsd: report.costUsd,
      trend: report.trend,
      sources: report.sources,
      daily: report.daily,
      series: report.series,
      groups: report.groups,
    },
    null,
    2,
  );
  return report;
}
