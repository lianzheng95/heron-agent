import type { SourceType } from "./types.js";
import { BUILTIN_PLUGINS, pluginForSourceType } from "./plugins/registry.js";

export interface ConnectorDefinition {
  id: SourceType;
  label: string;
  observe: "poll" | "push";
  auth: "none" | "url" | "token" | "path";
  description: string;
  /** Plugin that provides this source type; shown in the sources screen. */
  pluginId: string;
}

function authFor(type: SourceType, observe: "poll" | "push"): ConnectorDefinition["auth"] {
  if (
    observe === "push" ||
    type === "notion" ||
    type === "todoist" ||
    type === "amap" ||
    type === "imap_mail" ||
    type === "dingtalk_app" ||
    type === "wecom_app" ||
    type === "telegram" ||
    type === "slack_app" ||
    type === "ticktick" ||
    type === "yuque" ||
    type === "linear" ||
    type === "raindrop" ||
    type === "readwise" ||
    type === "caldav" ||
    type === "gitlab" ||
    type === "sentry" ||
    type === "jira"
  ) {
    return "token";
  }
  if (
    type === "arxiv" ||
    type === "github" ||
    type === "hackernews" ||
    type === "huggingface" ||
    type === "youtube" ||
    type === "reddit" ||
    type === "weather" ||
    type === "v2ex" ||
    type === "finance_fx" ||
    type === "ashare" ||
    type === "npm_pypi" ||
    type === "uptime" ||
    type === "podcast" ||
    type === "scholar_feeds" ||
    type === "steam" ||
    type === "webpage_diff"
  ) {
    return "none";
  }
  if (
    type === "wechat" ||
    type === "alipay" ||
    type === "obsidian" ||
    type === "mail_archive" ||
    type === "personal_finance" ||
    type === "apple_health"
  ) {
    return "path";
  }
  return "url";
}

const PLATFORM_LABELS: Partial<Record<SourceType, string>> = {
  webhook: "通用 Webhook",
  slack: "Slack",
  email: "邮件入站",
  wecom: "企业微信",
  dingtalk: "钉钉",
  ruliu: "如流",
};

/** Built-in connectors, derived from the plugin catalog. */
export const CONNECTORS: ConnectorDefinition[] = BUILTIN_PLUGINS.flatMap((plugin) =>
  (plugin.source?.types ?? []).map((type) => ({
    id: type,
    label: PLATFORM_LABELS[type] ?? plugin.source?.label ?? plugin.name,
    observe: plugin.source?.observe === "poll" ? ("poll" as const) : ("push" as const),
    auth: authFor(type, plugin.source?.observe === "poll" ? "poll" : "push"),
    description: plugin.source?.description ?? plugin.description,
    pluginId: plugin.id,
  })),
);

export function isPushSourceType(type: string): boolean {
  if (type === "digest" || type === "manual") return true;
  const plugin = pluginForSourceType(type);
  return plugin?.source?.observe === "push";
}

export function connectorById(id: string): ConnectorDefinition | undefined {
  return CONNECTORS.find((connector) => connector.id === id);
}

export function connectorSummary(): string {
  return CONNECTORS.map(
    (connector) => `${connector.id} | ${connector.label} | ${connector.observe} | auth=${connector.auth}`,
  ).join("\n");
}
