import type { SourceType } from "./types.js";

export interface ConnectorDefinition {
  id: SourceType;
  label: string;
  observe: "poll" | "push";
  auth: "none" | "url" | "token";
  description: string;
}

/** Built-in connectors. New integrations should register here, not in the runtime. */
export const CONNECTORS: ConnectorDefinition[] = [
  {
    id: "arxiv",
    label: "arXiv",
    observe: "poll",
    auth: "none",
    description: "arXiv Atom API; configure a category query and max items.",
  },
  {
    id: "rss",
    label: "RSS / Atom",
    observe: "poll",
    auth: "url",
    description: "Any public RSS or Atom feed.",
  },
  {
    id: "webhook",
    label: "Webhook",
    observe: "push",
    auth: "token",
    description: "Generic JSON POST endpoint for scripts, bots, and official platform callbacks.",
  },
  {
    id: "feishu",
    label: "Feishu / Lark",
    observe: "push",
    auth: "token",
    description: "Feishu event callback with URL challenge and im.message.receive_v1 messages (unencrypted).",
  },
  {
    id: "slack",
    label: "Slack Events",
    observe: "push",
    auth: "token",
    description: "Slack Events API message payloads; use the verification token in the endpoint query.",
  },
  {
    id: "email",
    label: "Email (inbound webhook)",
    observe: "push",
    auth: "token",
    description: "Inbound email webhook from Mailgun/Postmark/SendGrid. IMAP mailbox polling is not implemented yet.",
  },
  {
    id: "wecom",
    label: "WeCom / 企业微信",
    observe: "push",
    auth: "token",
    description: "Official WeCom bot/app event relay. Personal WeChat is not supported.",
  },
  {
    id: "dingtalk",
    label: "DingTalk / 钉钉",
    observe: "push",
    auth: "token",
    description: "Official DingTalk robot/event relay (JSON message text).",
  },
  {
    id: "ruliu",
    label: "Ruliu / 如流",
    observe: "push",
    auth: "token",
    description: "Official Ruliu bot/event relay (JSON message text).",
  },
  {
    id: "calendar",
    label: "Calendar (ICS)",
    observe: "poll",
    auth: "url",
    description: "Public or private ICS calendar feed.",
  },
];

export function isPushSourceType(type: string): boolean {
  return (
    type === "webhook" ||
    type === "feishu" ||
    type === "slack" ||
    type === "email" ||
    type === "wecom" ||
    type === "dingtalk" ||
    type === "ruliu" ||
    type === "digest" ||
    type === "manual"
  );
}

export function connectorById(id: string): ConnectorDefinition | undefined {
  return CONNECTORS.find((connector) => connector.id === id);
}

export function connectorSummary(): string {
  return CONNECTORS.map(
    (connector) => `${connector.id} | ${connector.label} | ${connector.observe} | auth=${connector.auth}`,
  ).join("\n");
}
