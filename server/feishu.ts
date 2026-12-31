/**
 * Feishu / Lark OpenAPI client.
 *
 * Deliberately a thin, dependency-free HTTP client: the control plane owns the
 * app secret, caches the tenant token and makes every call. Workers never see
 * either secret — they ask the tool gateway, exactly like `github_search_code`.
 *
 * Only the endpoints Heron actually uses are implemented, each one typed so a
 * malformed response fails loudly instead of silently producing an empty list.
 */
import type { SourceItem } from "./types.js";
import { assertPublicUrlSyntax, readBytesWithLimit } from "./net.js";

export const FEISHU_DEFAULT_DOMAIN = "https://open.feishu.cn";

/** Feishu returns `{ code, msg, data }`; `code !== 0` is a failure with its own reason. */
interface FeishuEnvelope<T> {
  code: number;
  msg?: string;
  data?: T;
}

interface TokenEnvelope {
  code: number;
  msg?: string;
  tenant_access_token?: string;
  expire?: number;
}

export class FeishuError extends Error {
  readonly code: number;
  readonly status?: number;
  constructor(message: string, code = -1, status?: number) {
    super(message);
    this.name = "FeishuError";
    this.code = code;
    this.status = status;
  }
}

/**
 * The capability is not usable yet because of a configuration gap (no app
 * credentials, no target chat). Distinct from `FeishuError`, which is the
 * remote API refusing something: this one is the user's next click.
 */
export class FeishuUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FeishuUnavailable";
  }
}

/** Codes worth explaining to a human, because the raw msg is usually cryptic. */
const ERROR_HINTS: Record<number, string> = {
  99991661: "tenant_access_token 无效，请检查 App ID / App Secret",
  99991663: "tenant_access_token 已过期（已尝试自动刷新一次）",
  99991672: "应用缺少该接口所需的权限：去开放平台「权限管理」里添加并发版",
  99991400: "请求过于频繁，被飞书限流，稍后重试",
  230002: "机器人不在该群里：先把应用/机器人拉进群",
  230013: "机器人没有访问该会话的权限",
  230020: "该消息类型不支持回复",
  230027:
    "缺少读群消息的权限：去开放平台「权限管理」加 im:message.group_msg（读群里全部消息）" +
    "或 im:message.group_at_msg:readonly（只收 @机器人 的消息），然后创建版本并发布",
  1770001: "参数不合法（检查 app_token / table_id / 链接是否完整）",
};

function hintFor(code: number): string {
  return ERROR_HINTS[code] ? `（${ERROR_HINTS[code]}）` : "";
}

export interface FeishuCredentials {
  appId: string;
  appSecret: string;
  /** Defaults to open.feishu.cn; set open.larksuite.com for the international Lark. */
  domain?: string;
}

export interface FeishuClientOptions {
  fetchImpl?: typeof fetch;
  /** Injectable clock so token expiry is testable. */
  now?: () => number;
  requestTimeoutMs?: number;
}

export interface FeishuChat {
  chatId: string;
  name: string;
  description?: string;
  chatMode?: string;
  external?: boolean;
  ownerId?: string;
}

export interface FeishuMention {
  /** open_id / user_id of the mentioned user. */
  id: string;
  name?: string;
}

export interface FeishuMessage {
  messageId: string;
  chatId: string;
  /** Milliseconds since epoch, normalised from Feishu's string "create_time". */
  createTime: number;
  msgType: string;
  text: string;
  senderType?: string;
  senderId?: string;
  /** Display name resolved through the contact API when the scope allows it. */
  senderName?: string;
  /** Everyone this message @-mentioned (the bot itself included). */
  mentions?: FeishuMention[];
  /** True when the message used @所有人. */
  mentionAll?: boolean;
  parentId?: string;
  threadId?: string;
}

export interface FeishuBotInfo {
  name: string;
  openId?: string;
  avatarUrl?: string;
}

export interface FeishuDocumentInfo {
  documentId: string;
  title: string;
  url?: string;
}

export interface FeishuSheetInfo {
  sheetId: string;
  title: string;
  rowCount?: number;
  columnCount?: number;
}

export interface FeishuBitableTable {
  tableId: string;
  name: string;
}

export interface FeishuBitableField {
  fieldId: string;
  fieldName: string;
  type: number;
}

export interface FeishuBitableRecord {
  recordId: string;
  fields: Record<string, unknown>;
}

export interface FeishuWikiNode {
  objToken: string;
  objType: string;
  title?: string;
  spaceId?: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Flatten a Feishu message body into readable text.
 *
 * `body.content` is a JSON *string* whose shape depends on `msg_type`; text and
 * post are the two that carry prose. Everything else becomes a bracketed
 * placeholder so the model knows something arrived without inventing content.
 */
export function messageText(msgType: string, content: unknown): string {
  const raw = typeof content === "string" ? content : textOf(asRecord(content)?.text);
  if (!raw) return msgType === "text" ? "" : `[${msgType}]`;

  if (msgType === "text") {
    try {
      const parsed = asRecord(JSON.parse(raw));
      return textOf(parsed?.text) || raw;
    } catch {
      return raw;
    }
  }

  if (msgType === "post") {
    try {
      const parsed = asRecord(JSON.parse(raw));
      if (!parsed) return raw;
      const lines: string[] = [];
      let body: Record<string, unknown> = parsed;
      if (!("content" in parsed) && !("title" in parsed)) {
        // Locale-wrapped post: {"zh_cn": {"title": ..., "content": [[...]]}, ...}
        const preferred = asRecord(parsed.zh_cn) ?? asRecord(parsed.en_us);
        const fallback = Object.values(parsed)
          .map(asRecord)
          .find((entry) => entry && ("content" in entry || "title" in entry));
        if (preferred && ("content" in preferred || "title" in preferred)) body = preferred;
        else if (fallback) body = fallback;
      }
      const rawContent = body.content;
      const contentRecord = asRecord(rawContent);
      const title = textOf(body.title) || (contentRecord ? textOf(contentRecord.title) : "");
      if (title) lines.push(title);
      // `content` is either a paragraph array or a locale map of paragraph arrays.
      let paragraphs: unknown[] = [];
      if (Array.isArray(rawContent)) {
        paragraphs = rawContent;
      } else if (contentRecord) {
        if (Array.isArray(contentRecord.content)) {
          paragraphs = contentRecord.content;
        } else {
          const localeList =
            (Array.isArray(contentRecord.zh_cn) ? contentRecord.zh_cn : undefined) ??
            (Array.isArray(contentRecord.en_us) ? contentRecord.en_us : undefined) ??
            Object.values(contentRecord).find((value) => Array.isArray(value));
          if (Array.isArray(localeList)) paragraphs = localeList;
        }
      }
      for (const paragraph of paragraphs) {
        if (!Array.isArray(paragraph)) continue;
        const line = paragraph
          .map((node) => {
            const item = asRecord(node);
            if (!item) return "";
            if (item.tag === "text") return textOf(item.text);
            if (item.tag === "a") return textOf(item.text) || textOf(item.href);
            if (item.tag === "at") return `@${textOf(item.user_name) || "someone"}`;
            if (item.tag === "img") return "[图片]";
            if (item.tag === "media") return "[视频]";
            if (item.tag === "emotion") return "[表情]";
            return textOf(item.text);
          })
          .join("");
        if (line.trim()) lines.push(line);
      }
      return lines.join("\n").trim();
    } catch {
      return raw;
    }
  }

  if (msgType === "image") return "[图片]";
  if (msgType === "file") {
    try {
      const parsed = asRecord(JSON.parse(raw));
      return `[文件] ${textOf(parsed?.file_name) || ""}`.trim();
    } catch {
      return "[文件]";
    }
  }
  if (msgType === "audio") return "[语音]";
  if (msgType === "media") return "[视频]";
  if (msgType === "sticker") return "[表情包]";
  if (msgType === "location") return "[位置]";
  if (msgType === "share_chat") return "[分享的群]";
  if (msgType === "share_user") return "[分享的名片]";
  if (msgType === "merge_forward") return "[合并转发消息]";
  if (msgType === "interactive") return "[卡片]";
  if (msgType === "system") return "";
  return `[${msgType}]`;
}

/**
 * Normalise Feishu's `mentions` array and put names back into the text.
 *
 * Text messages carry placeholders such as `@_user_1`, with the real identity in
 * `mentions`. Leaving the placeholder would hide who was addressed, and the
 * owner id is exactly what "did someone mention me" needs.
 */
export function parseMentions(
  raw: unknown,
  text: string,
): { mentions: FeishuMention[]; mentionAll: boolean; text: string } {
  if (!Array.isArray(raw)) return { mentions: [], mentionAll: /@_all\b/.test(text), text: text.replace(/@_all\b/g, "@所有人") };
  const mentions: FeishuMention[] = [];
  let mentionAll = /@_all\b/.test(text);
  const replacements: Array<{ token: string; name: string }> = [];
  for (const entry of raw) {
    const item = asRecord(entry);
    if (!item) continue;
    const id = asRecord(item.id) ?? {};
    const openId = textOf(id.open_id) || textOf(id.user_id) || textOf(item.key);
    const name = textOf(item.name);
    const key = textOf(item.key);
    const isEveryone =
      textOf(id.user_id) === "all" || name === "所有人" || key === "all" || key === "@_all";
    if (isEveryone) mentionAll = true;
    else if (openId) mentions.push({ id: openId, name: name || undefined });
    if (key && name) {
      // Feishu keys already carry the @ ("@_user_1"); a bare key needs one.
      const token = key.startsWith("@") ? key : `@${key}`;
      replacements.push({ token, name });
    }
  }
  let next = text;
  // Replace longer placeholder tokens first so `@_user_1` cannot corrupt `@_user_10`.
  replacements.sort((left, right) => right.token.length - left.token.length);
  for (const { token, name } of replacements) {
    next = next.split(token).join(`@${name}`);
  }
  if (mentionAll) next = next.replace(/@_all\b/g, "@所有人");
  return { mentions, mentionAll, text: next };
}

/**
 * One inbox item per Feishu message. Dedupe is the message id, which is stable
 * across redelivery.
 *
 * The sender is part of the abstract on purpose: a group message without "who
 * said it" cannot answer "有人@我时告诉我谁在找我", and the model has no other
 * way to learn the name.
 */
export function messageToItem(
  message: FeishuMessage,
  chat?: FeishuChat,
  options: { ownerOpenId?: string; ownerName?: string } = {},
): SourceItem | undefined {
  const text = message.text.trim();
  if (!text) return undefined;
  const where = chat?.name ? `「${chat.name}」` : "";
  const ownerId = options.ownerOpenId?.trim();
  const isOwner = Boolean(ownerId && message.senderId === ownerId);
  const sender = isOwner
    ? options.ownerName?.trim() || "我"
    : message.senderName?.trim() || message.senderId?.trim() || (message.senderType === "app" ? "机器人" : "某人");
  const mentionedOwner = Boolean(ownerId && message.mentions?.some((mention) => mention.id === ownerId));
  const mark = message.mentionAll ? "（@了所有人）" : mentionedOwner ? "（@了我）" : "";
  const firstLine = text.split("\n").find((line) => line.trim()) ?? text;
  return {
    externalId: message.messageId,
    title: firstLine.replace(/\s+/g, " ").trim().slice(0, 120),
    url: "",
    abstract: `${where}${sender}${mark}：${text}`.slice(0, 8_000),
    publishedAt: Number.isFinite(message.createTime) ? new Date(message.createTime).toISOString() : undefined,
  };
}

export class FeishuClient {
  private readonly creds: FeishuCredentials;
  private readonly options: FeishuClientOptions;
  private tokenValue?: string;
  private tokenExpiresAt = 0;
  /** open_id → display name (or a negative entry), so a busy group costs one lookup per person. */
  private readonly userNames = new Map<string, { name?: string; at: number }>();

  constructor(creds: FeishuCredentials, options: FeishuClientOptions = {}) {
    this.creds = creds;
    this.options = options;
  }

  get appId(): string {
    return this.creds.appId;
  }

  private get domain(): string {
    return (this.creds.domain || FEISHU_DEFAULT_DOMAIN).replace(/\/+$/, "");
  }

  private now(): number {
    return this.options.now ? this.options.now() : Date.now();
  }

  /** Tenant token, cached until just before it expires. */
  async tenantToken(force = false): Promise<string> {
    if (!force && this.tokenValue && this.now() < this.tokenExpiresAt) return this.tokenValue;
    const response = await this.send("POST", "/open-apis/auth/v3/tenant_access_token/internal", {
      body: { app_id: this.creds.appId, app_secret: this.creds.appSecret },
      auth: false,
    });
    let envelope: TokenEnvelope;
    try {
      envelope = (await response.json()) as TokenEnvelope;
    } catch {
      throw new FeishuError(`飞书认证返回了无法解析的响应（HTTP ${response.status}）`, -1, response.status);
    }
    if (!envelope?.tenant_access_token) {
      throw new FeishuError(
        `飞书认证失败：${envelope?.msg || "没有拿到 tenant_access_token"}${hintFor(envelope?.code ?? -1)}`,
        envelope?.code ?? -1,
        response.status,
      );
    }
    this.tokenValue = envelope.tenant_access_token;
    // Refresh a minute early so an in-flight request never presents a dead token.
    const rawExpire = Number(envelope.expire);
    const expireSec = Number.isFinite(rawExpire) && rawExpire > 0 ? rawExpire : 7200;
    const ttlMs = Math.max(60, expireSec - 60) * 1000;
    this.tokenExpiresAt = this.now() + ttlMs;
    return this.tokenValue;
  }

  private async send(
    method: string,
    path: string,
    input: { query?: Record<string, string | number | undefined>; body?: unknown; auth?: boolean; redirect?: RequestRedirect },
  ): Promise<Response> {
    const url = new URL(`${this.domain}${path}`);
    assertPublicUrlSyntax(url.toString());
    for (const [key, value] of Object.entries(input.query ?? {})) {
      if (value === undefined || value === "") continue;
      url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = { "content-type": "application/json; charset=utf-8" };
    if (input.auth !== false) headers.authorization = `Bearer ${await this.tenantToken()}`;
    const doFetch = this.options.fetchImpl ?? fetch;
    return doFetch(url.toString(), {
      method,
      headers,
      redirect: input.redirect,
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
      signal: AbortSignal.timeout(this.options.requestTimeoutMs ?? 20_000),
    });
  }

  /**
   * One authenticated call. Expired-token responses refresh once, which turns a
   * scheduled run that outlives a token into a normal success instead of an
   * error the model cannot fix.
   */
  private async call<T>(
    method: string,
    path: string,
    input: {
      query?: Record<string, string | number | undefined>;
      body?: unknown;
      auth?: boolean;
      retried?: boolean;
      /** Return the whole envelope instead of `data` (a few endpoints answer at the top level). */
      raw?: boolean;
    } = {},
  ): Promise<T> {
    const response = await this.send(method, path, input);
    let envelope: FeishuEnvelope<T> | undefined;
    try {
      envelope = (await response.json()) as FeishuEnvelope<T>;
    } catch {
      throw new FeishuError(`飞书返回了无法解析的响应（HTTP ${response.status}）`, -1, response.status);
    }
    if (envelope?.code === 0) {
      return (input.raw ? envelope : (envelope.data ?? {})) as T;
    }
    const code = Number(envelope?.code ?? -1);
    const expired = code === 99991663 || code === 99991661 || response.status === 401;
    if (expired && input.auth !== false && !input.retried) {
      await this.tenantToken(true);
      return this.call<T>(method, path, { ...input, retried: true });
    }
    throw new FeishuError(
      `飞书接口错误 ${code}：${envelope?.msg || `HTTP ${response.status}`}${hintFor(code)}`,
      code,
      response.status,
    );
  }

  // ------------------------------------------------------------------ identity

  /**
   * Which bot this app is. Also the cheapest "are these credentials right?" probe.
   *
   * `bot/v3/info` answers with `{code, msg, bot}` at the top level, so this reads
   * the whole envelope and tolerates both shapes.
   */
  async botInfo(): Promise<FeishuBotInfo> {
    const envelope = await this.call<{
      bot?: { app_name?: string; open_id?: string; avatar_url?: string };
      data?: { bot?: { app_name?: string; open_id?: string; avatar_url?: string } };
    }>("GET", "/open-apis/bot/v3/info", { raw: true });
    const bot = envelope?.bot ?? envelope?.data?.bot;
    return {
      name: bot?.app_name ?? "飞书机器人",
      openId: bot?.open_id,
      avatarUrl: bot?.avatar_url,
    };
  }

  /**
   * Display name for a sender open_id.
   *
   * Needs `contact:user.base:readonly`; without it Feishu answers with a
   * permission error, and this returns undefined so the item still carries the
   * raw open_id. Never throws: naming a sender must not block ingestion.
   */
  async userName(openId: string): Promise<string | undefined> {
    if (!openId) return undefined;
    const now = this.now();
    const cached = this.userNames.get(openId);
    if (cached && now - cached.at < 6 * 60 * 60_000) return cached.name;
    let timer: NodeJS.Timeout | undefined;
    try {
      const data = await Promise.race([
        this.call<{ user?: { name?: string } }>(
          "GET",
          `/open-apis/contact/v3/users/${encodeURIComponent(openId)}`,
          { query: { user_id_type: "open_id" } },
        ),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("user lookup timeout")), 2_500);
        }),
      ]);
      const name = textOf(data.user?.name) || undefined;
      this.userNames.set(openId, { name, at: this.now() });
      return name;
    } catch {
      // Negative-cache so a missing scope does not cost a request per message.
      this.userNames.set(openId, { at: this.now() });
      return undefined;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // ----------------------------------------------------------------------- im

  async listChats(): Promise<FeishuChat[]> {
    const chats: FeishuChat[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const data = await this.call<{
        items?: Array<Record<string, unknown>>;
        has_more?: boolean;
        page_token?: string;
      }>("GET", "/open-apis/im/v1/chats", { query: { page_size: 100, page_token: pageToken } });
      for (const item of data.items ?? []) {
        chats.push({
          chatId: textOf(item.chat_id),
          name: textOf(item.name),
          description: textOf(item.description),
          chatMode: textOf(item.chat_mode),
          external: Boolean(item.external),
          ownerId: textOf(item.owner_id),
        });
      }
      if (!data.has_more || !data.page_token) break;
      pageToken = data.page_token;
    }
    return chats.filter((chat) => chat.chatId);
  }

  /**
   * Messages newer than `startTime` (ms). `ByCreateTimeAsc` keeps the cursor
   * monotonic, so a poller never has to reconcile out-of-order pages.
   */
  async listMessages(
    chatId: string,
    options: {
      startTime?: number;
      endTime?: number;
      pageSize?: number;
      pageToken?: string;
      /** Asc is what a cursor-driven poller needs; Desc is what a "show latest" read wants. */
      sortType?: "ByCreateTimeAsc" | "ByCreateTimeDesc";
    } = {},
  ): Promise<{ messages: FeishuMessage[]; hasMore: boolean; pageToken?: string }> {
    const startSec =
      options.startTime !== undefined && Number.isFinite(options.startTime)
        ? Math.max(0, Math.floor(options.startTime / 1000))
        : undefined;
    const endSec =
      options.endTime !== undefined && Number.isFinite(options.endTime)
        ? Math.max(0, Math.floor(options.endTime / 1000))
        : undefined;
    const pageSize =
      typeof options.pageSize === "number" && Number.isFinite(options.pageSize)
        ? Math.min(50, Math.max(1, Math.floor(options.pageSize)))
        : 50;
    const data = await this.call<{
      items?: Array<Record<string, unknown>>;
      has_more?: boolean;
      page_token?: string;
    }>("GET", "/open-apis/im/v1/messages", {
      query: {
        container_id_type: "chat",
        container_id: chatId,
        start_time: startSec,
        end_time: endSec,
        sort_type: options.sortType ?? "ByCreateTimeAsc",
        page_size: pageSize,
        page_token: options.pageToken,
      },
    });
    const messages: FeishuMessage[] = [];
    for (const item of data.items ?? []) {
      const sender = asRecord(item.sender);
      const body = asRecord(item.body);
      const msgType = textOf(item.msg_type);
      const parsed = parseMentions(item.mentions, messageText(msgType, body?.content));
      const rawTime = Number(item.create_time);
      messages.push({
        messageId: textOf(item.message_id),
        chatId: textOf(item.chat_id) || chatId,
        createTime: Number.isFinite(rawTime) ? rawTime : 0,
        msgType,
        text: parsed.text,
        senderType: textOf(sender?.sender_type),
        senderId: textOf(sender?.id),
        mentions: parsed.mentions,
        mentionAll: parsed.mentionAll,
        parentId: textOf(item.parent_id) || undefined,
        threadId: textOf(item.thread_id) || undefined,
      });
    }
    return {
      messages: messages.filter((message) => message.messageId),
      hasMore: Boolean(data.has_more),
      pageToken: data.page_token,
    };
  }

  /** Send plain text into a chat (`oc_...` / `ou_...` / `on_...` depending on `receiveIdType`). */
  async sendText(receiveId: string, text: string, receiveIdType: "chat_id" | "open_id" | "user_id" | "email" | "union_id" = "chat_id"): Promise<string> {
    const data = await this.call<{ message_id?: string }>("POST", "/open-apis/im/v1/messages", {
      query: { receive_id_type: receiveIdType },
      body: {
        receive_id: receiveId,
        msg_type: "text",
        content: JSON.stringify({ text }),
      },
    });
    return textOf(data.message_id);
  }

  async replyText(messageId: string, text: string): Promise<string> {
    const data = await this.call<{ message_id?: string }>(
      "POST",
      `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`,
      { body: { msg_type: "text", content: JSON.stringify({ text }) } },
    );
    return textOf(data.message_id);
  }

  /** Drive files return bytes, unlike the JSON envelopes used for online documents. */
  async driveFileText(fileToken: string): Promise<string> {
    if (!/^[A-Za-z0-9_-]+$/.test(fileToken)) throw new FeishuError("飞书文件标识无效");
    const path = `/open-apis/drive/v1/files/${fileToken}/download`;
    for (let attempt = 0; ; attempt++) {
      const response = await this.send("GET", path, { redirect: "error" });
      const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ?? "";
      const disposition = response.headers.get("content-disposition") ?? "";
      const bytes = await readBytesWithLimit(response.body);
      if (response.status !== 200 || (mime === "application/json" && !disposition)) {
        let code = -1;
        const scopes = new Set<string>();
        try {
          const parsed = JSON.parse(bytes.toString("utf8"));
          if (Number.isInteger(parsed?.code)) code = parsed.code;
          if (code === 99991672 && Array.isArray(parsed.error?.permission_violations)) {
            for (const entry of parsed.error.permission_violations) {
              if (typeof entry?.subject === "string" && /^drive:[a-z._:]{1,64}$/.test(entry.subject))
                scopes.add(entry.subject);
            }
          }
        } catch { /* Some errors have a non-JSON body. Do not expose it. */ }
        if (!attempt && (response.status === 401 || code === 99991663 || code === 99991661)) {
          await this.tenantToken(true);
          continue;
        }
        const hint = hintFor(code) || (response.status === 403 ? "，请检查应用的云盘下载权限及文件访问授权" : "");
        const required = scopes.size ? "，可选权限包括 " + [...scopes].join("、") : "";
        throw new FeishuError(`飞书文件下载失败（HTTP ${response.status}，错误码 ${code}）${hint}${required}`, code, response.status);
      }
      if (bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4])) &&
          (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || /\.docx(?=[";\s]|$)/i.test(disposition))) {
        const { parseDocx } = await import("./apps/docs/import-docx.js");
        const { blocksToMarkdown } = await import("./apps/docs/markdown.js");
        return blocksToMarkdown(parseDocx(bytes).content);
      }
      const unsupported = new FeishuError("飞书文件无法按文本读取，请提供 UTF-8 文本（如 Markdown、TXT、CSV）或 DOCX 文件。");
      if (mime === "text/html" || bytes.subarray(0, 5).toString() === "%PDF-") throw unsupported;
      let text: string;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch { throw unsupported; }
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) || /^\s*<(?:!doctype html|html\b)/i.test(text)) throw unsupported;
      return text;
    }
  }

  // --------------------------------------------------------------------- docx

  async createDocument(title: string, folderToken?: string): Promise<FeishuDocumentInfo> {
    const data = await this.call<{ document?: { document_id?: string; title?: string; url?: string } }>(
      "POST",
      "/open-apis/docx/v1/documents",
      { body: { title, folder_token: folderToken } },
    );
    const id = textOf(data.document?.document_id);
    if (!id) throw new FeishuError("飞书没有返回文档 id", -1);
    return { documentId: id, title: textOf(data.document?.title) || title, url: textOf(data.document?.url) };
  }

  /** The plain-text view of a document: what a model should read first. */
  async documentRawContent(documentId: string): Promise<string> {
    const data = await this.call<{ content?: string }>(
      "GET",
      `/open-apis/docx/v1/documents/${encodeURIComponent(documentId)}/raw_content`,
    );
    return textOf(data.content);
  }

  /** Structural view: block ids + text, needed before editing a specific paragraph. */
  async listDocumentBlocks(documentId: string): Promise<Array<{ blockId: string; blockType: number; text: string }>> {
    const blocks: Array<{ blockId: string; blockType: number; text: string }> = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const data = await this.call<{
        items?: Array<Record<string, unknown>>;
        has_more?: boolean;
        page_token?: string;
      }>("GET", `/open-apis/docx/v1/documents/${encodeURIComponent(documentId)}/blocks`, {
        query: { page_size: 500, page_token: pageToken },
      });
      for (const block of data.items ?? []) {
        blocks.push({
          blockId: textOf(block.block_id),
          blockType: Number(block.block_type ?? 0),
          text: blockText(block),
        });
      }
      if (!data.has_more || !data.page_token) break;
      pageToken = data.page_token;
    }
    return blocks;
  }

  /**
   * Append one paragraph of plain text.
   *
   * `parentBlockId` defaults to the document root (whose block id equals the
   * document id); `index` -1 appends at the end.
   */
  async appendDocumentText(
    documentId: string,
    text: string,
    options: { parentBlockId?: string; index?: number } = {},
  ): Promise<void> {
    const parent = options.parentBlockId ?? documentId;
    await this.call("POST", `/open-apis/docx/v1/documents/${encodeURIComponent(documentId)}/blocks/${encodeURIComponent(parent)}/children`, {
      body: {
        children: [textBlock(text)],
        index: options.index ?? -1,
      },
    });
  }

  // ------------------------------------------------------------------ bitable

  async listBitableTables(appToken: string): Promise<FeishuBitableTable[]> {
    const data = await this.call<{ items?: Array<{ table_id?: string; name?: string }> }>(
      "GET",
      `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables`,
      { query: { page_size: 100 } },
    );
    return (data.items ?? [])
      .map((item) => ({ tableId: textOf(item.table_id), name: textOf(item.name) }))
      .filter((table) => table.tableId);
  }

  async listBitableFields(appToken: string, tableId: string): Promise<FeishuBitableField[]> {
    const data = await this.call<{ items?: Array<{ field_id?: string; field_name?: string; type?: number }> }>(
      "GET",
      `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/fields`,
      { query: { page_size: 100 } },
    );
    return (data.items ?? [])
      .map((item) => ({ fieldId: textOf(item.field_id), fieldName: textOf(item.field_name), type: Number(item.type ?? 0) }))
      .filter((field) => field.fieldId);
  }

  /**
   * Records, newest first unless the caller supplies a filter.
   *
   * `filter` is a Feishu `conditions` object, e.g.
   * `{ conjunction: "and", conditions: [{ field_name: "状态", operator: "is", value: ["待办"] }] }`.
   */
  async searchBitableRecords(
    appToken: string,
    tableId: string,
    options: { pageSize?: number; filter?: unknown; fieldNames?: string[]; viewId?: string } = {},
  ): Promise<{ records: FeishuBitableRecord[]; hasMore: boolean; total?: number }> {
    const rawPageSize = typeof options.pageSize === "number" && Number.isFinite(options.pageSize)
      ? Math.min(500, Math.max(1, Math.floor(options.pageSize)))
      : 20;
    const body: Record<string, unknown> = { page_size: rawPageSize };
    if (options.filter) body.filter = options.filter;
    if (options.fieldNames?.length) body.field_names = options.fieldNames;
    if (options.viewId) body.view_id = options.viewId;
    const data = await this.call<{
      items?: Array<{ record_id?: string; fields?: Record<string, unknown> }>;
      has_more?: boolean;
      total?: number;
    }>("POST", `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records/search`, { body });
    return {
      records: (data.items ?? [])
        .map((item) => ({ recordId: textOf(item.record_id), fields: item.fields ?? {} }))
        .filter((record) => record.recordId),
      hasMore: Boolean(data.has_more),
      total: typeof data.total === "number" ? data.total : undefined,
    };
  }

  async createBitableRecords(
    appToken: string,
    tableId: string,
    rows: Array<Record<string, unknown>>,
  ): Promise<string[]> {
    if (!rows.length) return [];
    const data = await this.call<{ records?: Array<{ record_id?: string }> }>(
      "POST",
      `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records/batch_create`,
      { body: { records: rows.map((fields) => ({ fields })) } },
    );
    return (data.records ?? []).map((record) => textOf(record.record_id)).filter(Boolean);
  }

  async updateBitableRecord(
    appToken: string,
    tableId: string,
    recordId: string,
    fields: Record<string, unknown>,
  ): Promise<void> {
    await this.call(
      "PUT",
      `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records/${encodeURIComponent(recordId)}`,
      { body: { fields } },
    );
  }

  // -------------------------------------------------------------------- sheets

  async listSheets(spreadsheetToken: string): Promise<FeishuSheetInfo[]> {
    const data = await this.call<{ sheets?: Array<Record<string, unknown>> }>(
      "GET",
      `/open-apis/sheets/v3/spreadsheets/${encodeURIComponent(spreadsheetToken)}/sheets/query`,
    );
    return (data.sheets ?? []).map((sheet) => {
      const grid = asRecord(sheet.grid_properties);
      return {
        sheetId: textOf(sheet.sheet_id),
        title: textOf(sheet.title),
        rowCount: grid ? Number(grid.row_count ?? 0) || undefined : undefined,
        columnCount: grid ? Number(grid.column_count ?? 0) || undefined : undefined,
      };
    });
  }

  /** `range` is `sheetId!A1:C10` (or a named range). Values come back as strings. */
  async readSheetRange(spreadsheetToken: string, range: string): Promise<string[][]> {
    const data = await this.call<{ valueRange?: { values?: unknown[][] } }>(
      "GET",
      `/open-apis/sheets/v2/spreadsheets/${encodeURIComponent(spreadsheetToken)}/values/${encodeURIComponent(range)}`,
    );
    return normalizeGrid(data.valueRange?.values);
  }

  async writeSheetRange(spreadsheetToken: string, range: string, values: unknown[][]): Promise<void> {
    await this.call("PUT", `/open-apis/sheets/v2/spreadsheets/${encodeURIComponent(spreadsheetToken)}/values`, {
      body: { valueRange: { range, values } },
    });
  }

  async appendSheetRows(spreadsheetToken: string, range: string, values: unknown[][]): Promise<string> {
    const data = await this.call<{ updates?: { updatedRange?: string } }>(
      "POST",
      `/open-apis/sheets/v2/spreadsheets/${encodeURIComponent(spreadsheetToken)}/values_append`,
      { body: { valueRange: { range, values } } },
    );
    return textOf(data.updates?.updatedRange);
  }

  // ---------------------------------------------------------------------- wiki

  /** Wiki links (`/wiki/<node>`) are not the underlying doc token; resolve first. */
  async resolveWikiNode(token: string): Promise<FeishuWikiNode> {
    const data = await this.call<{ node?: Record<string, unknown> }>("GET", "/open-apis/wiki/v2/spaces/get_node", {
      query: { token, obj_type: "wiki" },
    });
    const node = data.node ?? {};
    return {
      objToken: textOf(node.obj_token),
      objType: textOf(node.obj_type),
      title: textOf(node.title),
      spaceId: textOf(node.space_id),
    };
  }

  /**
   * List recently edited Feishu Drive files/documents (requires `drive:drive:readonly`
   * or `drive:file:readonly`). Used by Heron's background Activity Journal sensor so
   * document edits are persisted locally and rolled into daily/weekly briefings.
   */
  async listRecentDriveFiles(
    pageSize = 20,
  ): Promise<Array<{ token: string; name: string; type: string; url: string; modifiedTime: string }>> {
    const data = await this.call<{ files?: Array<Record<string, unknown>> }>("GET", "/open-apis/drive/v1/files", {
      query: {
        order_by: "EditedTime",
        direction: "DESC",
        page_size: String(Math.max(1, Math.min(50, pageSize))),
      },
    });
    const files = Array.isArray(data.files) ? data.files : [];
    return files
      .map((f) => {
        const token = textOf(f.token);
        const name = textOf(f.name) || token;
        const type = textOf(f.type) || "doc";
        const url = textOf(f.url);
        const rawMod = textOf(f.modified_time) || textOf(f.created_time);
        const num = Number(rawMod);
        const modifiedTime =
          Number.isFinite(num) && num > 1_000_000_000
            ? new Date(num < 10_000_000_000 ? num * 1000 : num).toISOString()
            : rawMod || new Date().toISOString();
        return { token, name, type, url, modifiedTime };
      })
      .filter((item) => Boolean(item.token));
  }
}

function textBlock(text: string): Record<string, unknown> {
  return {
    block_type: 2,
    text: {
      elements: [{ text_run: { content: text, text_element_style: {} } }],
      style: {},
    },
  };
}

/** Pull prose out of whichever block payload the document uses. */
function blockText(block: Record<string, unknown>): string {
  const keys = [
    "text",
    "heading1",
    "heading2",
    "heading3",
    "heading4",
    "heading5",
    "heading6",
    "heading7",
    "heading8",
    "heading9",
    "bullet",
    "ordered",
    "code",
    "quote",
    "todo",
    "callout",
  ];
  for (const key of keys) {
    const payload = asRecord(block[key]);
    const elements = payload?.elements;
    if (!Array.isArray(elements)) continue;
    const text = elements
      .map((element) => {
        const item = asRecord(element);
        return textOf(asRecord(item?.text_run)?.content);
      })
      .join("");
    if (text) return text;
  }
  return "";
}

function normalizeGrid(values: unknown): string[][] {
  if (!Array.isArray(values)) return [];
  return values.map((row) =>
    Array.isArray(row)
      ? row.map((cell) => {
          if (cell === null || cell === undefined) return "";
          if (typeof cell === "string") return cell;
          if (typeof cell === "number" || typeof cell === "boolean") return String(cell);
          if (Array.isArray(cell)) {
            return cell
              .map((part) => {
                const item = asRecord(part);
                return textOf(item?.text) || textOf(item?.link) || "";
              })
              .join("");
          }
          const object = asRecord(cell);
          return textOf(object?.text) || textOf(object?.link) || JSON.stringify(cell);
        })
      : [],
  );
}

/** Only take the token from the share URL. Never fetch the share host or forward query parameters. */
export function feishuFileToken(input: string): string | undefined {
  if (!input.includes("/file/") || /[\r\n\0\\]/.test(input)) return;
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.port || url.username || url.password ||
        !/^(?:[\w-]+\.)*(?:feishu\.cn|larksuite\.com)$/.test(url.hostname)) return;
    return /^\/file\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)?.[1];
  } catch { return; }
}

/** `https://x.feishu.cn/docx/ABC123` / `/wiki/XYZ` → kind + token, or undefined. */
export function parseFeishuDocUrl(input: string): { kind: "docx" | "wiki" | "sheets" | "base" | "file"; token: string } | undefined {
  const file = feishuFileToken(input);
  if (file) return { kind: "file", token: file };
  const match = input.match(/\/(docx|wiki|sheets|base)\/([A-Za-z0-9_-]+)/);
  if (!match) return undefined;
  return { kind: match[1] as "docx" | "wiki" | "sheets" | "base", token: match[2] };
}
