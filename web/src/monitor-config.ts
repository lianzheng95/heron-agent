import type { Monitor, MonitorOutput, Source, VolumePolicy } from "./types.js";

/** The full, persisted shape shown to the user as a JSON config document. */
export interface MonitorConfigDocument {
  id: string;
  name: string;
  enabled: boolean;
  sourceIds: string[];
  intent: string;
  createdAt: string;
  volume: VolumePolicy;
  maxSummaryChars?: number;
  tools?: string[];
  output?: MonitorOutput;
  group?: string;
}

/** Fields a user may change from the JSON editor. */
export interface EditableMonitorConfig {
  name: string;
  enabled: boolean;
  sourceIds: string[];
  intent: string;
  volume: VolumePolicy;
  maxSummaryChars?: number | null;
  tools?: string[];
  output?: MonitorOutput;
  group?: string;
}

export type ParseMonitorConfigResult =
  | { ok: true; config: EditableMonitorConfig }
  | { ok: false; error: string };

const ALLOWED_KEYS = new Set(["id", "name", "enabled", "sourceIds", "intent", "createdAt", "volume", "maxSummaryChars", "tools", "output", "group", "schemaVersion"]);
const VOLUME_KEYS = new Set(["mode", "minIntervalMinutes", "topK", "maxTasksPerDay"]);
const TOOL_NAMES = new Set([
  "web_fetch",
  "citations_lookup",
  "github_search_code",
  "github_repo_releases",
  "github_repo_issues",
  "hn_top_stories",
  "hn_search",
  "hf_daily_papers",
  "hf_search_models",
  "notes_recent",
  "notes_search",
  "notes_read",
  "youtube_channel_videos",
  "reddit_subreddit",
  "reddit_search",
  "notion_search",
  "notion_read_page",
  "notion_query_database",
  "mail_recent",
  "mail_search",
  "weather_forecast",
  "rail_train_search",
  "travel_search_links",
  "travel_price_feed_status",
  "meituan_search_links",
  "dianping_search_links",
  "jd_search",
  "jd_rush_cart",
  "jd_purchase_handoff",
  "taobao_search",
  "taobao_rush_cart",
  "taobao_purchase_handoff",
  "boss_search",
  "boss_resume_match",
  "boss_apply_handoff",
  "maimai_search",
  "maimai_resume_match",
  "maimai_outreach_handoff",
  "resume_status",
  "resume_save",
  "jobs_public_search",
  "jobs_resume_match",
  "v2ex_topics",
  "todoist_tasks",
  "todoist_add_task",
  "fx_rates",
  "crypto_quote",
  "ashare_quote",
  "ashare_quant_analyze",
  "ashare_screen",
  "amap_route",
  "amap_search_poi",
  "amap_geocode",
  "imap_recent",
  "imap_search",
  "dingtalk_send",
  "dingtalk_todos",
  "dingtalk_create_todo",
  "wecom_send_message",
  "wecom_schedules",
  "wecom_robot_send",
  "telegram_updates",
  "telegram_send_message",
  "slack_history",
  "slack_search",
  "slack_post_message",
  "ticktick_tasks",
  "ticktick_add_task",
  "yuque_search",
  "yuque_read_doc",
  "yuque_repo_docs",
  "linear_issues",
  "linear_create_issue",
  "raindrop_bookmarks",
  "raindrop_add_bookmark",
  "readwise_highlights",
  "readwise_reader_list",
  "caldav_events",
  "caldav_create_event",
  "package_info",
  "package_vulns",
  "uptime_check",
  "gitlab_merge_requests",
  "gitlab_issues",
  "gitlab_pipelines",
  "sentry_issues",
  "sentry_issue_detail",
  "jira_search",
  "jira_issue",
  "podcast_search",
  "podcast_episodes",
  "openreview_papers",
  "pubmed_search",
  "finance_transactions",
  "finance_summary",
  "health_summary",
  "health_metrics",
  "steam_app_details",
  "steam_news",
  "steam_recent_games",
  "webpage_snapshot",
  "arxiv_search",
  "web_search",
  "read_file",
  "list_files",
  "remember",
  "notify_user",
  "calendar_upcoming",
  "calendar_search",
  "wechat_recent",
  "wechat_search",
  "alipay_transactions",
  "alipay_summary",
  "feishu_list_chats",
  "feishu_read_messages",
  "feishu_send_message",
  "feishu_doc",
  "feishu_bitable",
  "feishu_sheet",
  "docs_add_comment",
  "docs_append_blocks",
  "docs_create",
  "docs_delete",
  "docs_delete_block",
  "docs_duplicate",
  "docs_duplicate_block",
  "docs_export",
  "docs_get_stats",
  "docs_insert_blocks",
  "docs_list",
  "docs_list_comments",
  "docs_list_versions",
  "docs_move_block",
  "docs_read",
  "docs_replace_content",
  "docs_replace_text",
  "docs_resolve_comment",
  "docs_restore",
  "docs_restore_version",
  "docs_search",
  "docs_trash",
  "docs_update_block",
  "docs_update_meta",
  "office_capabilities",
  "office_create_folder",
  "office_list_folders",
  "office_move_to_folder",
  "office_search",
  "sheets_add_chart",
  "sheets_add_sheet",
  "sheets_clear_range",
  "sheets_create",
  "sheets_delete",
  "sheets_delete_cols",
  "sheets_delete_rows",
  "sheets_delete_sheet",
  "sheets_duplicate",
  "sheets_export",
  "sheets_find",
  "sheets_format_range",
  "sheets_get_workbook",
  "sheets_insert_cols",
  "sheets_insert_rows",
  "sheets_list",
  "sheets_merge_cells",
  "sheets_read_range",
  "sheets_replace",
  "sheets_restore",
  "sheets_search",
  "sheets_sort_range",
  "sheets_trash",
  "sheets_update_sheet",
  "sheets_write_formulas",
  "sheets_write_range",
  "slides_add_elements",
  "slides_add_slide",
  "slides_create",
  "slides_delete",
  "slides_delete_element",
  "slides_delete_slide",
  "slides_duplicate",
  "slides_export",
  "slides_get_deck",
  "slides_list",
  "slides_reorder_slides",
  "slides_replace_text",
  "slides_restore",
  "slides_search",
  "slides_set_notes",
  "slides_set_theme",
  "slides_trash",
  "slides_update_element",
  "slides_update_slide",
  "write_file",
  "docs_delete_comment",
  "sheets_import",
  "slides_duplicate_slide",
  "docs_get_outline",
  "office_import_workbench",
  "sheets_conditional_format",
  "sheets_set_validation",
  "slides_group_elements",
  "slides_ungroup_elements",
  "docs_upload_image",
  "sheets_cell_note",
  "slides_import_pptx",
  "sheets_pivot_table",
  "sheets_sheet_copy",
  "sheets_comment",
  "sheets_clean",
  "slides_set_animation",
  "slides_comment",
  "sheets_filter_view",
  "sheets_sparkline",
  "slides_update_layout",
  "sheets_image",
  "sheets_protect",
  "sheets_transform",
  "sheets_update_chart",
  "docs_compare_versions",
  "docs_import_docx",
  "sheets_formula_audit",
  "sheets_history",
  "docs_translate",
  "office_trash",
  "sheets_ai_format",
  "slides_manage_layout",
]);
const OUTPUT_KEYS = new Set(["channel", "notify", "webhookUrl", "chatId"]);

export function monitorConfigDocument(monitor: Monitor): MonitorConfigDocument {
  return {
    id: monitor.id,
    name: monitor.name,
    enabled: monitor.enabled,
    sourceIds: [...monitor.sourceIds],
    intent: monitor.intent,
    createdAt: monitor.createdAt,
    volume: { ...monitor.volume },
    ...(monitor.maxSummaryChars ? { maxSummaryChars: monitor.maxSummaryChars } : {}),
    ...(monitor.tools?.length ? { tools: [...monitor.tools] } : {}),
    ...(monitor.output ? { output: { ...monitor.output } } : {}),
    ...(monitor.group ? { group: monitor.group } : {}),
  };
}

export function formatVolumePolicy(policy: VolumePolicy): string {
  if (policy.mode === "immediate") return `每条即时 · 每日 ≤${policy.maxTasksPerDay}`;
  if (policy.mode === "continuous") return `有新内容就分析 · 每次最多 ${policy.topK} 条 · 每日 ≤${policy.maxTasksPerDay}`;
  const interval =
    policy.minIntervalMinutes >= 60
      ? `${Math.round((policy.minIntervalMinutes / 60) * 10) / 10}h`
      : `${policy.minIntervalMinutes}m`;
  return `每 ${interval} 最多 ${policy.topK} 条 · 每日 ≤${policy.maxTasksPerDay}`;
}

const COST_PER_ITEM = 0.003;

export function formatCostEstimate(policy: VolumePolicy): string {
  const batch = Math.max(1, policy.topK) * COST_PER_ITEM;
  const daily = Math.max(1, policy.maxTasksPerDay) * COST_PER_ITEM;
  return `每篇约 $${COST_PER_ITEM.toFixed(3)} · 每次约 $${batch.toFixed(3)} · 每天上限 $${daily.toFixed(2)}`;
}

export function formatMonitorConfig(monitor: Monitor): string {
  return JSON.stringify(monitorConfigDocument(monitor), null, 2);
}

/**
 * Parse an edited JSON document. `id` and `createdAt` are displayed so the
 * object is a complete config, but they are read-only. Unknown keys are
 * rejected instead of silently dropped, which keeps edits predictable.
 */
export function parseMonitorConfig(
  text: string,
  current: Monitor,
  sources: Source[],
): ParseMonitorConfigResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { ok: false, error: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}` };
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, error: "根节点必须是一个 JSON object。" };
  }

  let object = value as Record<string, unknown>;
  // The share button downloads a portable bundle (`{ version, monitor, sources }`).
  // Accept it here too, mapping its source names onto this instance's sources, so
  // a downloaded config can be pasted back without a separate import step.
  if (object.monitor !== undefined) {
    const bundleMonitor = object.monitor;
    if (typeof bundleMonitor !== "object" || bundleMonitor === null || Array.isArray(bundleMonitor)) {
      return { ok: false, error: "分享包的 monitor 字段必须是 JSON object。" };
    }
    const bundleSources = Array.isArray(object.sources) ? object.sources : [];
    const sourceIds = bundleSources
      .map((entry) =>
        entry && typeof entry === "object" ? String((entry as Record<string, unknown>).name ?? "").trim() : "",
      )
      .filter(Boolean)
      .map((name) => sources.find((source) => source.name === name)?.id)
      .filter((id): id is string => Boolean(id));
    object = {
      ...(bundleMonitor as Record<string, unknown>),
      id: current.id,
      createdAt: current.createdAt,
      enabled: current.enabled,
      sourceIds: sourceIds.length ? sourceIds : current.sourceIds,
    };
  }

  const unknown = Object.keys(object).filter((key) => !ALLOWED_KEYS.has(key));
  if (unknown.length) {
    return { ok: false, error: `不支持的字段：${unknown.join(", ")}。` };
  }

  if (object.id !== undefined && object.id !== current.id) {
    return { ok: false, error: `id 不可修改（当前为 ${current.id}）。` };
  }
  if (object.createdAt !== undefined && object.createdAt !== current.createdAt) {
    return { ok: false, error: "createdAt 不可修改。" };
  }

  if (typeof object.name !== "string" || !object.name.trim()) {
    return { ok: false, error: "name 必须是非空字符串。" };
  }
  const name = object.name.trim();
  if (name.length > 120) {
    return { ok: false, error: "name 最长 120 个字符。" };
  }

  if (typeof object.intent !== "string" || !object.intent.trim()) {
    return { ok: false, error: "intent 必须是非空字符串。" };
  }
  const intent = object.intent.trim();
  if (intent.length > 4000) {
    return { ok: false, error: "intent 最长 4000 个字符。" };
  }

  if (typeof object.enabled !== "boolean") {
    return { ok: false, error: "enabled 必须是 true 或 false。" };
  }

  if (!Array.isArray(object.sourceIds) || object.sourceIds.length === 0) {
    return { ok: false, error: "sourceIds 必须是非空数组。" };
  }
  if (!object.sourceIds.every((id) => typeof id === "string")) {
    return { ok: false, error: "sourceIds 必须全部是字符串。" };
  }
  const sourceIds = (object.sourceIds as string[]).map((id) => id.trim());
  if (sourceIds.some((id) => !id)) {
    return { ok: false, error: "sourceIds 不能包含空字符串。" };
  }
  if (new Set(sourceIds).size !== sourceIds.length) {
    return { ok: false, error: "sourceIds 不能重复。" };
  }

  const available = sources.map((source) => source.id);
  const missing = sourceIds.filter((id) => !available.includes(id));
  if (missing.length) {
    return {
      ok: false,
      error: `未知 sourceId：${missing.join(", ")}。可用：${available.join(", ") || "（无，先添加 Source）"}`,
    };
  }

  const volumeResult =
    object.volume === undefined ? ({ ok: true, volume: current.volume } as const) : parseVolume(object.volume);
  if (!volumeResult.ok) return volumeResult;

  const toolsResult = parseTools(object.tools);
  if (!toolsResult.ok) return toolsResult;
  const outputResult = parseOutput(object.output);
  if (!outputResult.ok) return outputResult;
  if (object.group !== undefined && typeof object.group !== "string") {
    return { ok: false, error: "group 必须是字符串。" };
  }
  const group = typeof object.group === "string" ? object.group.trim() : "";
  if (group.length > 40) return { ok: false, error: "group 最长 40 个字符。" };

  let maxSummaryChars: number | null | undefined;
  if (object.maxSummaryChars === null) {
    maxSummaryChars = null;
  } else if (object.maxSummaryChars !== undefined) {
    if (typeof object.maxSummaryChars !== "number" || !Number.isInteger(object.maxSummaryChars) || object.maxSummaryChars < 1 || object.maxSummaryChars > 4_000) {
      return { ok: false, error: "maxSummaryChars 必须是 1-4000 的整数，或 null。" };
    }
    maxSummaryChars = object.maxSummaryChars;
  }

  return {
    ok: true,
    config: {
      name,
      enabled: object.enabled,
      sourceIds,
      intent,
      volume: volumeResult.volume,
      ...(maxSummaryChars === undefined ? {} : { maxSummaryChars }),
      ...(toolsResult.tools ? { tools: toolsResult.tools } : {}),
      ...(outputResult.output ? { output: outputResult.output } : {}),
      ...(group ? { group } : {}),
    },
  };
}

function parseTools(input: unknown): { ok: true; tools?: string[] } | { ok: false; error: string } {
  if (input === undefined) return { ok: true };
  if (!Array.isArray(input) || !input.every((item) => typeof item === "string")) {
    return { ok: false, error: "tools 必须是字符串数组。" };
  }
  const unknown = (input as string[]).filter((name) => !TOOL_NAMES.has(name));
  if (unknown.length) return { ok: false, error: `未知工具：${unknown.join(", ")}。可用：${[...TOOL_NAMES].join(", ")}。` };
  return { ok: true, tools: [...new Set(input as string[])] };
}

function parseOutput(input: unknown): { ok: true; output?: MonitorOutput } | { ok: false; error: string } {
  if (input === undefined) return { ok: true };
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "output 必须是 JSON object。" };
  }
  const value = input as Record<string, unknown>;
  const unknown = Object.keys(value).filter((key) => !OUTPUT_KEYS.has(key));
  if (unknown.length) return { ok: false, error: `output 不支持的字段：${unknown.join(", ")}。` };
  const notify = value.notify === "approval" ? "approval" : value.notify === "always" || value.notify === undefined ? "always" : undefined;
  if (!notify) return { ok: false, error: "output.notify 必须是 always 或 approval。" };

  if (value.channel === "feishu") {
    const chatId = typeof value.chatId === "string" ? value.chatId.trim() : "";
    if (!chatId) return { ok: false, error: "飞书通道需要 chatId（oc_...）。" };
    return { ok: true, output: { channel: "feishu", notify, chatId } };
  }

  const channel = value.channel === "webhook" ? "webhook" : value.channel === "local" || value.channel === undefined ? "local" : undefined;
  if (!channel) return { ok: false, error: "output.channel 必须是 local、webhook 或 feishu。" };
  const webhookUrl = typeof value.webhookUrl === "string" ? value.webhookUrl.trim() : "";
  if (channel === "webhook" && !/^https?:\/\//i.test(webhookUrl)) {
    return { ok: false, error: "webhook 通道需要 http(s) webhookUrl。" };
  }
  return {
    ok: true,
    output: channel === "webhook" ? { channel, notify, webhookUrl } : { channel: "local", notify },
  };
}

function parseVolume(input: unknown): { ok: true; volume: VolumePolicy } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "volume 必须是一个 JSON object。" };
  }
  const value = input as Record<string, unknown>;
  const unknown = Object.keys(value).filter((key) => !VOLUME_KEYS.has(key));
  if (unknown.length) {
    return { ok: false, error: `volume 不支持的字段：${unknown.join(", ")}。` };
  }
  if (value.mode !== "continuous" && value.mode !== "immediate" && value.mode !== "rate_limited") {
    return { ok: false, error: "volume.mode 必须是 continuous、immediate 或 rate_limited。" };
  }
  const minIntervalMinutes = value.minIntervalMinutes;
  if (typeof minIntervalMinutes !== "number" || !Number.isFinite(minIntervalMinutes) || minIntervalMinutes < 1 || minIntervalMinutes > 10_080) {
    return { ok: false, error: "volume.minIntervalMinutes 必须在 1-10080 之间。" };
  }
  const topK = value.topK;
  if (typeof topK !== "number" || !Number.isFinite(topK) || topK < 1 || topK > 50) {
    return { ok: false, error: "volume.topK 必须在 1-50 之间。" };
  }
  const maxTasksPerDay = value.maxTasksPerDay;
  if (typeof maxTasksPerDay !== "number" || !Number.isFinite(maxTasksPerDay) || maxTasksPerDay < 1 || maxTasksPerDay > 200) {
    return { ok: false, error: "volume.maxTasksPerDay 必须在 1-200 之间。" };
  }
  return {
    ok: true,
    volume: {
      mode: value.mode as VolumePolicy["mode"],
      minIntervalMinutes: Math.round(minIntervalMinutes),
      topK: Math.round(topK),
      maxTasksPerDay: Math.round(maxTasksPerDay),
    },
  };
}
