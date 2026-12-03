import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Source, SourceItem } from "./types.js";
import { stripHtml } from "./net.js";

export const MAX_WEBHOOK_ITEMS = 50;

export function createWebhookSecret(): string {
  return randomBytes(24).toString("hex");
}

export function webhookBaseUrl(): string {
  const base = process.env.PUBLIC_BASE_URL || `http://127.0.0.1:${process.env.PORT || 8787}`;
  return base.replace(/\/+$/, "");
}

export function webhookEndpoint(source: Source): string {
  const base = `${webhookBaseUrl()}/api/hooks/${encodeURIComponent(source.id)}`;
  return source.config.secret ? `${base}?token=${encodeURIComponent(source.config.secret)}` : base;
}

export function verifyWebhookSecret(expected: string | undefined, provided: unknown): boolean {
  if (!expected || typeof provided !== "string" || !provided) return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(provided);
  return left.length === right.length && timingSafeEqual(left, right);
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    const text = stringValue(value);
    if (text) return text;
  }
  return undefined;
}

/** Accept either plain text or common JSON-string message bodies (e.g. Feishu). */
function textValue(value: unknown): string | undefined {
  const text = firstString(value);
  if (!text) return undefined;
  if (text.startsWith("{")) {
    try {
      const parsed = objectValue(JSON.parse(text));
      const nested = firstString(parsed?.text, parsed?.content, parsed?.body);
      if (nested) return stripHtml(nested).slice(0, 8000);
    } catch {
      // not JSON; use the raw text
    }
  }
  return stripHtml(text).slice(0, 8000);
}

function dateValue(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "number" && Number.isFinite(value)) {
    const millis = value < 1_000_000_000_000 ? value * 1000 : value;
    const date = new Date(millis);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (/^\d{10,13}$/.test(trimmed)) {
      return dateValue(Number(trimmed));
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
    return undefined;
  }
  return undefined;
}

function payloadItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  const object = objectValue(payload);
  if (!object) return [payload];
  for (const key of ["items", "events", "data"]) {
    if (Array.isArray(object[key])) return object[key] as unknown[];
  }
  return [payload];
}

function itemFromPayload(raw: unknown): SourceItem | undefined {
  if (typeof raw === "string") {
    const text = stripHtml(raw).slice(0, 8000);
    if (!text) return undefined;
    return {
      externalId: createHash("sha256").update(raw).digest("hex").slice(0, 24),
      title: text.slice(0, 80),
      url: "",
      abstract: text,
      publishedAt: new Date().toISOString(),
    };
  }

  const object = objectValue(raw);
  if (!object) return undefined;
  const event = objectValue(object.event);
  const message = objectValue(object.message) ?? objectValue(event?.message);
  const text =
    textValue(message?.content) ??
    textValue(message?.text) ??
    textValue(event?.text) ??
    textValue(object.text) ??
    textValue(object.content) ??
    textValue(object.body) ??
    textValue(object.description) ??
    textValue(object.summary);
  const title = firstString(object.title, object.subject, event?.title, message?.title) ?? text?.slice(0, 80);
  if (!title && !text) return undefined;

  const externalId =
    firstString(
      object.id,
      object.externalId,
      object.guid,
      object.event_id,
      event?.event_id,
      event?.message_id,
      message?.message_id,
    ) ?? createHash("sha256").update(JSON.stringify(object)).digest("hex").slice(0, 24);
  const url = firstString(object.url, object.link, object.href, message?.link, event?.link) ?? "";
  const publishedAt =
    dateValue(object.publishedAt) ??
    dateValue(object.timestamp) ??
    dateValue(object.created_at) ??
    dateValue(event?.create_time) ??
    dateValue(event?.ts) ??
    dateValue(message?.create_time);

  return {
    externalId,
    title: stripHtml(title || text || "Webhook event"),
    url,
    abstract: text || undefined,
    publishedAt,
  };
}

function slackTimestamp(value: unknown): string | undefined {
  const raw = stringValue(value);
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds)) return undefined;
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function itemFromSlack(raw: unknown): SourceItem | undefined {
  const object = objectValue(raw);
  if (!object) return undefined;
  const event = objectValue(object.event) ?? object;
  const text =
    textValue(event.text) ??
    textValue(object.text) ??
    textValue(objectValue(event.message)?.text);
  if (!text) return undefined;

  const channel = firstString(event.channel, object.channel);
  const ts = firstString(event.ts, object.ts);
  const externalId =
    (channel && ts ? `${channel}:${ts}` : undefined) ??
    firstString(event.client_msg_id, object.event_id, event.event_ts) ??
    createHash("sha256").update(JSON.stringify(object)).digest("hex").slice(0, 24);

  return {
    externalId,
    title: text.slice(0, 80),
    url: "",
    abstract: text,
    publishedAt: slackTimestamp(ts),
  };
}

function itemFromEmail(raw: unknown): SourceItem | undefined {
  const object = objectValue(raw);
  if (!object) return undefined;
  const headers = objectValue(object.headers);
  const subject = firstString(object.Subject, object.subject, headers?.Subject, headers?.subject);
  const text = textValue(
    object["body-plain"] ??
      object.TextBody ??
      object["stripped-text"] ??
      object.text ??
      object.plain ??
      object.html ??
      object.body,
  );
  if (!subject && !text) return undefined;

  const from = firstString(object.From, object.from, headers?.From, headers?.from);
  const messageId = firstString(
    object["Message-Id"],
    object.MessageID,
    object.messageId,
    headers?.["message-id"],
    headers?.["Message-Id"],
  );
  const url = firstString(object.url, object.link);
  const publishedAt = dateValue(object.timestamp ?? object.Date ?? object.date ?? object.created_at);
  const abstract = [from ? `From: ${from}` : "", text ?? ""].filter(Boolean).join("\n\n");

  return {
    externalId:
      messageId ??
      createHash("sha256").update(JSON.stringify(object)).digest("hex").slice(0, 24),
    title: stripHtml(subject ?? text?.slice(0, 80) ?? "Email"),
    url: url ?? "",
    abstract: abstract || undefined,
    publishedAt,
  };
}

function itemFromChatEvent(raw: unknown): SourceItem | undefined {
  const object = objectValue(raw);
  if (!object) return undefined;
  const event = objectValue(object.event) ?? object;
  const message = objectValue(event.message) ?? objectValue(object.message);
  const textObject = objectValue(object.text) ?? objectValue(event.text);
  const contentObject = objectValue(object.content);
  const text =
    textValue(message?.content) ??
    textValue(message?.text) ??
    textValue(textObject?.content) ??
    textValue(textObject?.text) ??
    textValue(contentObject?.text) ??
    textValue(contentObject?.content) ??
    textValue(event.text) ??
    textValue(object.content) ??
    textValue(object.Content) ??
    textValue(object.text) ??
    textValue(object.body);
  if (!text) return undefined;

  const externalId =
    firstString(
      object.msgId,
      object.MsgId,
      object.msgid,
      object.message_id,
      object.messageId,
      object.event_id,
      event.msgId,
      event.MsgId,
      event.msgid,
      event.message_id,
      message?.msgid,
      message?.message_id,
    ) ?? createHash("sha256").update(JSON.stringify(object)).digest("hex").slice(0, 24);
  const url = firstString(object.url, object.link, event.url, event.link, message?.link);
  const publishedAt =
    dateValue(object.createAt) ??
    dateValue(object.CreateTime) ??
    dateValue(object.create_time) ??
    dateValue(object.timestamp) ??
    dateValue(event.create_time) ??
    dateValue(message?.create_time);

  return {
    externalId,
    title: stripHtml(text.slice(0, 80)),
    url: url ?? "",
    abstract: text,
    publishedAt,
  };
}

function itemFromFeishu(raw: unknown): SourceItem | undefined {
  const object = objectValue(raw);
  if (!object) return undefined;
  const event = objectValue(object.event) ?? object;
  const message = objectValue(object.message) ?? objectValue(event.message);
  const text =
    textValue(message?.content) ??
    textValue(message?.text) ??
    textValue(event.text) ??
    textValue(object.text);
  if (!text) return undefined;

  const externalId =
    firstString(message?.message_id, event.message_id, object.event_id, event.event_id) ??
    createHash("sha256").update(JSON.stringify(object)).digest("hex").slice(0, 24);

  return {
    externalId,
    title: text.slice(0, 80),
    url: firstString(message?.link, event.link, object.url) ?? "",
    abstract: text,
    publishedAt:
      dateValue(message?.create_time) ??
      dateValue(event.create_time) ??
      dateValue(object.create_time),
  };
}

export type WebhookFormat =
  | "auto"
  | "feishu"
  | "slack"
  | "email"
  | "wecom"
  | "dingtalk"
  | "ruliu";

function safeWebhookUrl(raw: string | undefined): string {
  const clean = raw?.trim() ?? "";
  return /^https?:\/\//i.test(clean) ? clean : "";
}

/** Normalize arbitrary JSON into the same SourceItem shape used by pollers. */
export function normalizeWebhookPayload(payload: unknown, format: WebhookFormat = "auto"): SourceItem[] {
  return payloadItems(payload)
    .slice(0, MAX_WEBHOOK_ITEMS)
    .map((raw) => {
      if (format === "slack") return itemFromSlack(raw) ?? itemFromPayload(raw);
      if (format === "feishu") return itemFromFeishu(raw) ?? itemFromPayload(raw);
      if (format === "email") return itemFromEmail(raw) ?? itemFromPayload(raw);
      if (format === "wecom" || format === "dingtalk" || format === "ruliu") {
        return itemFromChatEvent(raw) ?? itemFromPayload(raw);
      }
      return itemFromPayload(raw);
    })
    .filter((item): item is SourceItem => Boolean(item))
    .map((item) => ({ ...item, url: safeWebhookUrl(item.url) }));
}
