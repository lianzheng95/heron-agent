import type { ChatToolTrace, MonitorOutputChannel, ScheduleFrequency, TaskStatus } from "../types";

export function relativeTime(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

export function timeLabel(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

export function statusWord(status: TaskStatus): string {
  return (
    {
      queued: "排队中",
      running: "处理中",
      waiting_user: "等待你",
      done: "已完成",
      cancelled: "已跳过",
      failed: "失败",
    }[status] ?? status
  );
}

export const CHANNEL_OPTIONS: Array<{ value: MonitorOutputChannel; label: string; hint: string }> = [
  { value: "local", label: "本地通知中心", hint: "写入应用内通知铃铛与系统托盘通知" },
  { value: "feishu", label: "飞书机器人", hint: "投递到指定飞书群或单聊会话" },
  { value: "telegram", label: "Telegram", hint: "通过 Telegram Bot 推送（需启用 Telegram 插件）" },
  { value: "slack_app", label: "Slack", hint: "通过 Slack Bot 推送（需启用 Slack 插件）" },
  { value: "dingtalk_app", label: "钉钉应用", hint: "通过钉钉机器人推送（需启用钉钉插件）" },
  { value: "wecom_app", label: "企业微信", hint: "通过企业微信应用推送（需启用企微插件）" },
  { value: "webhook", label: "自定义 Webhook", hint: "POST JSON 到任意外部 HTTPS Webhook" },
];

export function channelLabel(channel?: string): string {
  if (!channel || channel === "local") return "本地通知";
  const hit = CHANNEL_OPTIONS.find((item) => item.value === channel);
  return hit ? hit.label : channel;
}

export function frequencyLabel(frequency?: ScheduleFrequency, weekday?: number): string {
  if (frequency === "once") return "单次";
  if (frequency === "weekdays") return "工作日";
  if (frequency === "weekly") {
    const names = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    return `每周 · ${names[weekday ?? 1] ?? "周一"}`;
  }
  return "每天";
}

export function folderBasename(dirPath?: string): string {
  if (!dirPath) return "workspace";
  const clean = dirPath.replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || clean || "workspace";
}

export interface ToolMeta {
  icon: string;
  label: string;
  detail?: string;
}

function parseToolArgs(tool: ChatToolTrace): Record<string, unknown> {
  try {
    return JSON.parse(tool.input ?? "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function toolMeta(tool: ChatToolTrace): ToolMeta {
  const args = parseToolArgs(tool);
  const text = (key: string) => (typeof args[key] === "string" ? String(args[key]) : "");
  switch (tool.name) {
    case "list_monitors":
      return { icon: "▤", label: "查看了自动化任务" };
    case "list_sources":
      return { icon: "▤", label: "读取了信息源列表" };
    case "create_monitor":
      return { icon: "＋", label: "创建了持续盯盘任务", detail: text("name") };
    case "update_monitor":
      return { icon: "✎", label: "更新了自动化任务", detail: text("name") };
    case "delete_monitor":
      return { icon: "✕", label: "删除了自动化任务", detail: text("name") };
    case "create_schedule":
      return { icon: "⏱", label: "创建了定时执行任务", detail: text("time") || text("instruction").slice(0, 28) };
    case "list_schedules":
      return { icon: "⏱", label: "查看了定时执行计划" };
    case "delete_schedule":
      return { icon: "✕", label: "删除了定时执行计划" };
    case "run_task":
      return { icon: "▶", label: "派发了后台异步任务", detail: text("title") || text("instruction").slice(0, 28) };
    case "add_source":
    case "add_rss_source":
    case "add_webhook_source":
    case "add_calendar_source":
      return { icon: "＋", label: "添加了信息源", detail: text("name") };
    case "update_source":
      return { icon: "✎", label: "修改了信息源配置", detail: text("name") || text("id") };
    case "remove_source":
      return { icon: "✕", label: "移除了信息源", detail: text("id") };
    case "read_profile":
      return { icon: "▤", label: "读取了用户画像" };
    case "update_profile":
      return { icon: "✎", label: "更新了用户画像" };
    case "recall_memory":
      return { icon: "◎", label: "检索了长期记忆", detail: text("query") };
    case "remember_fact":
      return { icon: "◎", label: "写入了长期记忆" };
    case "list_tasks":
      return { icon: "▤", label: "查看了处理结果" };
    case "get_task":
      return { icon: "▤", label: "读取了一条结果详情" };
    case "list_inbox":
      return { icon: "▥", label: "查看了收件箱" };
    case "route_inbox_item":
      return { icon: "⇥", label: "分派了收件箱条目", detail: text("monitor") };
    case "usage_report":
      return { icon: "▦", label: "查询了运行指标与开销" };
    case "daily_digest":
      return { icon: "☰", label: "生成了今日简报" };
    case "weekly_digest":
      return { icon: "▦", label: "生成了本周周报" };
    case "web_fetch":
      return { icon: "↗", label: "抓取了网页正文", detail: text("url").replace(/^https?:\/\//, "").slice(0, 48) };
    case "web_search":
      return { icon: "⌕", label: "执行了联网检索", detail: text("query") };
    case "list_files":
      return { icon: "📁", label: "浏览了工作区目录", detail: text("dir") || "." };
    case "read_file":
      return { icon: "📄", label: "读取了工作区文件", detail: text("path") };
    case "write_file":
      return { icon: "✍️", label: "写入了工作区文件", detail: text("path") };
    case "create_artifact":
      return { icon: "🗂️", label: "生成了工作台交付物", detail: text("title") };
    case "citations_lookup":
      return { icon: "⌕", label: "查询了学术引用数" };
    case "github_search_code":
      return { icon: "⌕", label: "搜索了 GitHub 代码", detail: text("query") };
    case "list_pending_messages":
      return { icon: "▤", label: "查看了待审批投递" };
    case "decide_message":
      return { icon: "✎", label: "审批了一条外发消息" };
    default:
      return { icon: "✦", label: `调用工具 ${tool.name.replaceAll("_", " ")}` };
  }
}
