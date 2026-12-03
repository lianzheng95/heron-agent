import tls from "node:tls";
import type { Duplex } from "node:stream";
import { assertPublicUrl } from "../../net.js";
import type { Source, SourceItem } from "../../types.js";
import { VERSION } from "../../version.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import {
  PluginHttpError,
  clampInt,
  str,
  stripHtmlTags,
  toolFail,
  toolOk,
} from "../http-kit.js";

export type ImapPresetId = "163" | "126" | "yeah" | "netease_ent" | "qq" | "gmail" | "outlook" | "custom";

export interface ImapPreset {
  id: ImapPresetId;
  label: string;
  host: string;
  port: number;
  sendImapId: boolean;
}

export const IMAP_PRESETS: Record<ImapPresetId, ImapPreset> = {
  "163": { id: "163", label: "网易 163 邮箱", host: "imap.163.com", port: 993, sendImapId: true },
  "126": { id: "126", label: "网易 126 邮箱", host: "imap.126.com", port: 993, sendImapId: true },
  yeah: { id: "yeah", label: "网易 Yeah 邮箱", host: "imap.yeah.net", port: 993, sendImapId: true },
  netease_ent: { id: "netease_ent", label: "网易企业邮箱", host: "imaphz.qiye.163.com", port: 993, sendImapId: true },
  qq: { id: "qq", label: "QQ 邮箱", host: "imap.qq.com", port: 993, sendImapId: false },
  gmail: { id: "gmail", label: "Gmail", host: "imap.gmail.com", port: 993, sendImapId: false },
  outlook: { id: "outlook", label: "Outlook / Office 365", host: "outlook.office365.com", port: 993, sendImapId: false },
  custom: { id: "custom", label: "自定义 IMAP 服务器", host: "", port: 993, sendImapId: false },
};

export interface ImapConnectionConfig {
  preset?: ImapPresetId | string;
  host: string;
  port: number;
  username: string;
  password: string;
  mailbox: string;
  sendImapId: boolean;
}

export type ImapConnectFn = (options: {
  host: string;
  port: number;
  servername: string;
  timeoutMs: number;
}) => Promise<Duplex>;

export interface ImapSessionOptions {
  timeoutMs?: number;
  connectImpl?: ImapConnectFn;
  /** Skip DNS/SSRF check only in unit tests mocking connectImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface ImapEmailMessage {
  uid: string;
  messageId?: string;
  from: string;
  to: string;
  subject: string;
  date?: string;
  snippet: string;
  mailbox: string;
}

export class ImapError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "ImapError";
    this.code = code;
  }
}

export function normalizeImapPreset(raw: unknown): ImapPresetId {
  const value = str(raw).toLowerCase() as ImapPresetId;
  return value in IMAP_PRESETS ? value : "163";
}

export function resolveImapConfig(config: Record<string, unknown>, overrides: Partial<ImapConnectionConfig> = {}): ImapConnectionConfig {
  const presetId = normalizeImapPreset(overrides.preset ?? config.preset);
  const preset = IMAP_PRESETS[presetId];
  const host = str(overrides.host ?? config.host) || preset.host;
  const port = clampInt(overrides.port ?? config.port, preset.port || 993, 1, 65535);
  const username = str(overrides.username ?? config.username);
  const password = str(overrides.password ?? config.password) || str(process.env.IMAP_PASSWORD);
  const mailbox = sanitizeImapValue(str(overrides.mailbox ?? config.mailbox) || "INBOX") || "INBOX";
  const sendImapId =
    overrides.sendImapId !== undefined
      ? Boolean(overrides.sendImapId)
      : preset.sendImapId || /\.(163|126|yeah)\.(com|net)$/i.test(host);

  return { preset: presetId, host, port, username, password, mailbox, sendImapId };
}

/**
 * Strip CR/LF/NUL and control chars so user-supplied values can never inject extra IMAP commands.
 */
export function sanitizeImapValue(raw: string): string {
  return raw.replace(/[\r\n\0\u0001-\u001f\u007f]+/g, " ").trim();
}

/**
 * Safely encode a value as an RFC 3501 quoted string, neutralizing CRLF/control characters and escaping `\` and `"`.
 */
export function quoteImapString(raw: string): string {
  const clean = sanitizeImapValue(raw);
  const escaped = clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}

/**
 * Decode RFC 2047 MIME encoded words (`=?charset?B?...?=` and `=?charset?Q?...?=`).
 */
export function decodeMimeWords(input: string): string {
  if (!input || !input.includes("=?")) return input;
  // Per RFC 2047 §6.2, linear whitespace between adjacent encoded words is ignored.
  const collapsed = input.replace(/(\?=\s+)(?==\?)/g, "?=");
  return collapsed.replace(/=\?([^?\s]+)\?([bBqQ])\?([^?]*)\?=/g, (full, rawCharset: string, encoding: string, payload: string) => {
    try {
      let bytes: Uint8Array;
      if (encoding.toUpperCase() === "B") {
        bytes = Buffer.from(payload, "base64");
      } else {
        const out: number[] = [];
        for (let i = 0; i < payload.length; i += 1) {
          const ch = payload[i];
          if (ch === "_") {
            out.push(0x20);
          } else if (ch === "=" && i + 2 < payload.length && /^[0-9A-Fa-f]{2}$/.test(payload.slice(i + 1, i + 3))) {
            out.push(Number.parseInt(payload.slice(i + 1, i + 3), 16));
            i += 2;
          } else {
            out.push(payload.charCodeAt(i) & 0xff);
          }
        }
        bytes = Uint8Array.from(out);
      }
      const rawNorm = rawCharset.trim().toLowerCase().replace(/^["']|["']$/g, "");
      const charset =
        rawNorm === "gb2312" || rawNorm === "gbk" ? "gb18030" : rawNorm === "utf8" ? "utf-8" : rawNorm || "utf-8";
      try {
        return new TextDecoder(charset, { fatal: false }).decode(bytes);
      } catch {
        return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      }
    } catch {
      return full;
    }
  });
}

function parseHeadersBlock(rawHeaders: string): Record<string, string> {
  const unfolded = rawHeaders.replace(/\r\n[ \t]+/g, " ").replace(/\n[ \t]+/g, " ");
  const out: Record<string, string> = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = decodeMimeWords(line.slice(idx + 1).trim());
    if (key && !(key in out)) out[key] = val;
  }
  return out;
}

function decodeBodySnippet(rawBody: string): string {
  const cleaned = rawBody
    .replace(/=[\r\n]+/g, "")
    .replace(/\r\n/g, "\n")
    .trim();
  const stripped = /<[a-z][\s\S]*>/i.test(cleaned) ? stripHtmlTags(cleaned) : cleaned;
  return stripped.replace(/\n{3,}/g, "\n\n").slice(0, 1_200).trim();
}

export interface ImapResponse {
  tag: string;
  status: "OK" | "NO" | "BAD";
  text: string;
  untagged: string[];
}

const MAX_IMAP_BUFFER_BYTES = 4 * 1024 * 1024;

function defaultTlsConnect(options: { host: string; port: number; servername: string; timeoutMs: number }): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect(
      {
        host: options.host,
        port: options.port,
        servername: options.servername,
        rejectUnauthorized: true,
      },
      () => {
        socket.setTimeout(options.timeoutMs);
        socket.once("timeout", () => {
          socket.destroy(new ImapError(`IMAP 连接空闲超时（${options.host}:${options.port}）`, "TIMEOUT"));
        });
        resolve(socket);
      },
    );
    const timer = setTimeout(() => {
      socket.destroy(new ImapError(`连接 IMAP 服务器超时（${options.host}:${options.port}）`, "TIMEOUT"));
    }, options.timeoutMs);
    socket.once("secureConnect", () => clearTimeout(timer));
    socket.once("error", (err) => {
      clearTimeout(timer);
      reject(new ImapError(`无法连接 IMAP 服务器（${options.host}:${options.port}）：${err.message}`, "CONNECT_ERROR"));
    });
  });
}

/**
 * Minimal pure-Node RFC 3501 IMAP client with literal-aware framing,
 * RFC 2971 ID support (NetEase 163/126/Yeah), and explicit timeouts.
 */
export class ImapClient {
  private socket: Duplex | undefined;
  private buffer = Buffer.alloc(0);
  private tagCounter = 0;
  private readonly timeoutMs: number;
  private readonly connectImpl: ImapConnectFn;
  private readonly skipPublicUrlCheck: boolean;
  private waiters: Array<() => void> = [];
  private closedError: Error | undefined;

  constructor(options: ImapSessionOptions = {}) {
    this.timeoutMs = clampInt(options.timeoutMs, 15_000, 500, 60_000);
    this.connectImpl = options.connectImpl ?? defaultTlsConnect;
    this.skipPublicUrlCheck = Boolean(options.skipPublicUrlCheck);
  }

  private notifyWaiters(): void {
    const list = this.waiters.splice(0, this.waiters.length);
    for (const wake of list) wake();
  }

  async connect(host: string, port: number): Promise<string> {
    const cleanHost = sanitizeImapValue(host);
    if (!cleanHost || /[\s/\\:@]/.test(cleanHost)) {
      throw new ImapError("IMAP 服务器地址无效，请填写合法域名或公网主机名。", "INVALID_HOST");
    }
    if (!this.skipPublicUrlCheck) {
      await assertPublicUrl(`https://${cleanHost}`);
    }

    const socket = await this.connectImpl({
      host: cleanHost,
      port: clampInt(port, 993, 1, 65535),
      servername: cleanHost,
      timeoutMs: this.timeoutMs,
    });
    this.socket = socket;

    socket.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      if (this.buffer.length + buf.length > MAX_IMAP_BUFFER_BYTES) {
        this.closedError = new ImapError("IMAP 响应超出最大缓冲限制。", "BUFFER_OVERFLOW");
        this.buffer = Buffer.alloc(0);
        try {
          socket.destroy(this.closedError);
        } catch {
          // ignore
        }
        this.notifyWaiters();
        return;
      }
      this.buffer = Buffer.concat([this.buffer, buf]);
      this.notifyWaiters();
    });
    socket.on("error", (err: Error) => {
      this.closedError = err instanceof ImapError ? err : new ImapError(`IMAP 连接异常：${err.message}`, "SOCKET_ERROR");
      this.notifyWaiters();
    });
    socket.on("close", () => {
      if (!this.closedError) this.closedError = new ImapError("IMAP 连接已关闭。", "CLOSED");
      this.notifyWaiters();
    });

    const greeting = await this.readLogicalMessage();
    if (!greeting.startsWith("* OK") && !greeting.startsWith("* PREAUTH")) {
      throw new ImapError(`IMAP 服务器拒绝连接：${greeting.slice(0, 160)}`, "GREETING_ERROR");
    }
    return greeting;
  }

  private async waitForData(deadlineMs: number): Promise<void> {
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      throw new ImapError("IMAP 服务器响应超时。", "TIMEOUT");
    }
    if (this.closedError) throw this.closedError;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(onData);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new ImapError("IMAP 服务器响应超时。", "TIMEOUT"));
      }, remaining);
      const onData = () => {
        clearTimeout(timer);
        resolve();
      };
      this.waiters.push(onData);
    });
  }

  /**
   * Read one complete RFC 3501 logical response, consuming any embedded `{N}\r\n<N bytes>` literals.
   */
  private async readLogicalMessage(): Promise<string> {
    const deadline = Date.now() + this.timeoutMs;
    const parts: string[] = [];

    while (true) {
      const crlfIdx = this.buffer.indexOf("\r\n");
      if (crlfIdx < 0) {
        await this.waitForData(deadline);
        continue;
      }
      const lineBuf = this.buffer.subarray(0, crlfIdx);
      this.buffer = this.buffer.subarray(crlfIdx + 2);
      const line = lineBuf.toString("utf8");
      parts.push(line);

      const literalMatch = /\{(\d+)\}$/.exec(line);
      if (!literalMatch) {
        return parts.join("\r\n");
      }

      const literalBytes = Number.parseInt(literalMatch[1], 10);
      if (!Number.isFinite(literalBytes) || literalBytes < 0 || literalBytes > 2_000_000) {
        throw new ImapError("IMAP 响应字面量大小异常。", "PROTOCOL_ERROR");
      }
      while (this.buffer.length < literalBytes) {
        await this.waitForData(deadline);
      }
      const litBuf = this.buffer.subarray(0, literalBytes);
      this.buffer = this.buffer.subarray(literalBytes);
      parts.push(litBuf.toString("utf8"));
    }
  }

  async command(cmd: string): Promise<ImapResponse> {
    if (!this.socket) throw new ImapError("IMAP 尚未建立连接。", "NOT_CONNECTED");
    this.tagCounter += 1;
    const tag = `A${String(this.tagCounter).padStart(4, "0")}`;
    const wire = `${tag} ${cmd}\r\n`;
    await new Promise<void>((resolve, reject) => {
      this.socket!.write(wire, "utf8", (err?: Error | null) => {
        if (err) reject(new ImapError(`发送 IMAP 指令失败：${err.message}`, "WRITE_ERROR"));
        else resolve();
      });
    });

    const untagged: string[] = [];
    while (true) {
      const msg = await this.readLogicalMessage();
      if (msg.startsWith(`${tag} `)) {
        const rest = msg.slice(tag.length + 1);
        const match = /^(OK|NO|BAD)\b\s*(.*)$/is.exec(rest);
        const status = (match?.[1]?.toUpperCase() ?? "BAD") as "OK" | "NO" | "BAD";
        const text = (match?.[2] ?? rest).trim();
        return { tag, status, text, untagged };
      }
      untagged.push(msg);
    }
  }

  async login(username: string, password: string, sendImapId: boolean): Promise<void> {
    const res = await this.command(`LOGIN ${quoteImapString(username)} ${quoteImapString(password)}`);
    if (res.status !== "OK") {
      throw new ImapError(
        `IMAP 登录失败（${res.text || res.status}）：网易/QQ 邮箱请确认已开启 IMAP 服务并填写客户端授权码而非登录密码。`,
        "AUTH_FAILED",
      );
    }
    if (sendImapId) {
      // RFC 2971 ID command required by NetEase (163/126/Yeah/Enterprise) before SELECT.
      await this.command(`ID ("name" "heron-agent" "version" "${VERSION}" "vendor" "heron")`);
    }
  }

  async select(mailbox: string): Promise<{ exists: number }> {
    const res = await this.command(`SELECT ${quoteImapString(mailbox)}`);
    if (res.status !== "OK") {
      throw new ImapError(`打开邮箱文件夹「${mailbox}」失败：${res.text || res.status}`, "SELECT_FAILED");
    }
    let exists = 0;
    for (const line of res.untagged) {
      const m = /^\*\s+(\d+)\s+EXISTS\b/i.exec(line);
      if (m) exists = Number.parseInt(m[1], 10);
    }
    return { exists };
  }

  async searchUids(params: { unseenOnly?: boolean; fromFilter?: string; subjectFilter?: string; query?: string } = {}): Promise<string[]> {
    const tokens: string[] = [];
    tokens.push(params.unseenOnly ? "UNSEEN" : "ALL");
    const fromFilter = sanitizeImapValue(str(params.fromFilter));
    if (fromFilter) tokens.push(`FROM ${quoteImapString(fromFilter)}`);
    const subjectFilter = sanitizeImapValue(str(params.subjectFilter));
    if (subjectFilter) tokens.push(`SUBJECT ${quoteImapString(subjectFilter)}`);
    const query = sanitizeImapValue(str(params.query));
    if (query) tokens.push(`TEXT ${quoteImapString(query)}`);

    const res = await this.command(`UID SEARCH ${tokens.join(" ")}`);
    if (res.status !== "OK") {
      throw new ImapError(`IMAP 邮件搜索失败：${res.text || res.status}`, "SEARCH_FAILED");
    }
    const uids: string[] = [];
    for (const line of res.untagged) {
      const m = /^\*\s+SEARCH\b(.*)$/i.exec(line);
      if (!m) continue;
      for (const tok of m[1].trim().split(/\s+/)) {
        if (/^\d+$/.test(tok)) uids.push(tok);
      }
    }
    return uids;
  }

  async fetchMessages(uids: string[], mailbox: string): Promise<ImapEmailMessage[]> {
    const cleanUids = uids.filter((u) => /^\d+$/.test(u));
    if (!cleanUids.length) return [];
    const sequence = cleanUids.join(",");
    const res = await this.command(
      `UID FETCH ${sequence} (UID ENVELOPE BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE MESSAGE-ID)] BODY.PEEK[TEXT]<0.4096>)`,
    );
    if (res.status !== "OK") {
      throw new ImapError(`IMAP 拉取邮件内容失败：${res.text || res.status}`, "FETCH_FAILED");
    }
    return parseImapFetchResponses(res.untagged, mailbox);
  }

  async logout(): Promise<void> {
    if (!this.socket) return;
    try {
      await this.command("LOGOUT");
    } catch {
      // Best-effort logout
    } finally {
      this.close();
    }
  }

  close(): void {
    if (!this.socket) return;
    try {
      this.socket.destroy();
    } catch {
      // ignore
    }
    this.socket = undefined;
  }
}

/**
 * Parse untagged `* <seq> FETCH (...)` payloads returned by `UID FETCH` into normalized messages.
 */
export function parseImapFetchResponses(untagged: string[], mailbox: string): ImapEmailMessage[] {
  const out: ImapEmailMessage[] = [];
  const seen = new Set<string>();

  for (const entry of untagged) {
    if (!/^\*\s+\d+\s+FETCH\b/i.test(entry)) continue;
    const uidMatch = /\bUID\s+(\d+)\b/i.exec(entry);
    const uid = uidMatch?.[1] ?? "";
    if (!uid || seen.has(uid)) continue;

    // Extract HEADER.FIELDS literal content
    let rawHeaders = "";
    const headerMatch = /BODY\[HEADER\.FIELDS\s*\([^)]*\)\]\s*\{\d+\}\r?\n([\s\S]*?)(?=\s*BODY\[TEXT\]|\s*ENVELOPE|\s*UID\s+\d+|\)\s*$)/i.exec(entry);
    if (headerMatch) rawHeaders = headerMatch[1];

    // Extract BODY[TEXT]<0> literal content
    let rawBody = "";
    const bodyMatch = /BODY\[TEXT\](?:<\d+>)?\s*\{\d+\}\r?\n([\s\S]*?)(?=\)\s*$)/i.exec(entry);
    if (bodyMatch) rawBody = bodyMatch[1];

    const headers = parseHeadersBlock(rawHeaders);
    const messageId = headers["message-id"]?.replace(/^<|>$/g, "").trim() || undefined;
    const from = headers.from || "未知发件人";
    const to = headers.to || "";
    const subject = headers.subject || "(无主题)";
    const rawDate = headers.date;
    const parsedDate = rawDate && Number.isFinite(Date.parse(rawDate)) ? new Date(rawDate).toISOString() : undefined;
    const snippet = decodeBodySnippet(rawBody);

    seen.add(uid);
    out.push({
      uid,
      messageId,
      from,
      to,
      subject,
      date: parsedDate,
      snippet,
      mailbox,
    });
  }

  // Sort newest UID first
  out.sort((a, b) => Number(b.uid) - Number(a.uid));
  return out;
}

export async function runImapSession<T>(
  config: ImapConnectionConfig,
  fn: (client: ImapClient) => Promise<T>,
  options: ImapSessionOptions = {},
): Promise<T> {
  if (!config.host) throw new ImapError("尚未配置 IMAP 服务器地址（host）。", "MISSING_CONFIG");
  if (!config.username) throw new ImapError("尚未配置邮箱账号（username）。", "MISSING_CONFIG");
  if (!config.password) throw new ImapError("尚未配置邮箱授权码/密码（password）。", "MISSING_CONFIG");

  const client = new ImapClient(options);
  try {
    await client.connect(config.host, config.port);
    await client.login(config.username, config.password, config.sendImapId);
    return await fn(client);
  } finally {
    await client.logout();
  }
}

export async function fetchImapMessages(
  params: {
    mailbox?: string;
    unseenOnly?: boolean;
    fromFilter?: string;
    subjectFilter?: string;
    query?: string;
    limit?: number;
  },
  pluginConfig: Record<string, unknown>,
  options: ImapSessionOptions = {},
): Promise<ImapEmailMessage[]> {
  const cfg = resolveImapConfig(pluginConfig, { mailbox: params.mailbox || undefined });
  const limit = clampInt(params.limit, 15, 1, 50);

  return runImapSession(
    cfg,
    async (client) => {
      await client.select(cfg.mailbox);
      const uids = await client.searchUids({
        unseenOnly: params.unseenOnly,
        fromFilter: params.fromFilter,
        subjectFilter: params.subjectFilter,
        query: params.query,
      });
      if (!uids.length) return [];
      const tail = uids.slice(-limit);
      return client.fetchMessages(tail, cfg.mailbox);
    },
    options,
  );
}

export function imapMessageToSourceItem(msg: ImapEmailMessage): SourceItem {
  const uniquePart = msg.messageId || msg.uid;
  const externalId = `imap:${msg.mailbox}:${uniquePart}`;
  const meta = [`发件人：${msg.from}`, msg.to ? `收件人：${msg.to}` : "", `文件夹：${msg.mailbox} (UID ${msg.uid})`]
    .filter(Boolean)
    .join(" · ");
  return {
    externalId,
    title: `${msg.subject} — ${msg.from}`.slice(0, 200),
    url: `imap://${encodeURIComponent(msg.mailbox)}/${encodeURIComponent(msg.uid)}`,
    abstract: [meta, msg.snippet].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
    publishedAt: msg.date,
  };
}

export async function fetchImapMailSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: ImapSessionOptions = {},
): Promise<SourceItem[]> {
  const mailbox = str(source.config.mailbox) || str(pluginConfig.mailbox) || "INBOX";
  const unseenOnly = source.config.unseenOnly === undefined ? true : Boolean(source.config.unseenOnly);
  const messages = await fetchImapMessages(
    {
      mailbox,
      unseenOnly,
      fromFilter: str(source.config.fromFilter) || undefined,
      subjectFilter: str(source.config.subjectFilter) || undefined,
      query: str(source.config.query) || undefined,
      limit: clampInt(source.config.maxItems, 15, 1, 50),
    },
    pluginConfig,
    options,
  );
  return messages.map(imapMessageToSourceItem);
}

export async function testImapMailConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: ImapSessionOptions = {},
): Promise<PluginTestResult> {
  const cfg = resolveImapConfig(context.config);
  if (!cfg.host || !cfg.username || !cfg.password) {
    return {
      ok: false,
      message: "请完整填写 IMAP 服务器（或选择邮箱预设）、邮箱账号与授权码/密码后重试。",
    };
  }
  try {
    const info = await runImapSession(
      cfg,
      async (client) => client.select(cfg.mailbox),
      options,
    );
    return {
      ok: true,
      message: `IMAP 连接正常（${cfg.host}:${cfg.port}，${cfg.mailbox} 共 ${info.exists} 封邮件）`,
      detail: { host: cfg.host, port: cfg.port, mailbox: cfg.mailbox, exists: info.exists, sentImapId: cfg.sendImapId },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatEmailLine(msg: ImapEmailMessage): string {
  const datePart = msg.date ? ` (${msg.date.slice(0, 16).replace("T", " ")})` : "";
  const snip = msg.snippet ? `\n  ${msg.snippet.replace(/\s+/g, " ").slice(0, 160)}` : "";
  return `- [UID ${msg.uid}] ${msg.subject} — ${msg.from}${datePart}${snip}`;
}

export const imapMailPlugin: PluginManifest = {
  id: "imap_mail",
  name: "IMAP 实时邮箱（网易/QQ/Gmail）",
  description: "通过原生 TLS IMAP 直连网易 163/126/Yeah、QQ、Gmail、Outlook 等邮箱，实时拉取未读邮件并支持按发件人与主题检索。",
  icon: "📬",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "实时盯紧重要邮件、账单与验证码通知，支持网易 RFC 2971 ID 握手与常见邮箱一键预设。",
  setupHint: "选择邮箱预设并填写邮箱地址与客户端授权码（网易/QQ 需在网页端开启 IMAP 并生成授权码），点击测试连接即可启用。",
  fields: [
    {
      key: "preset",
      label: "邮箱服务商预设",
      type: "select",
      default: "163",
      options: Object.values(IMAP_PRESETS).map((p) => ({ value: p.id, label: p.label })),
      hint: "网易 163/126/Yeah/企业邮箱会自动发送 RFC 2971 ID 命令。",
    },
    {
      key: "host",
      label: "IMAP 服务器地址（自定义时必填）",
      type: "text",
      placeholder: "留空则按预设自动填充，例如 imap.163.com",
    },
    {
      key: "port",
      label: "IMAP TLS 端口",
      type: "number",
      default: 993,
      min: 1,
      max: 65535,
    },
    {
      key: "username",
      label: "邮箱账号",
      type: "text",
      required: true,
      placeholder: "例如 user@163.com",
    },
    {
      key: "password",
      label: "邮箱授权码 / 密码",
      type: "password",
      required: true,
      secret: true,
      placeholder: "客户端授权码（支持环境变量 IMAP_PASSWORD）",
      hint: "网易/QQ 需填授权码；Gmail 请使用应用专用密码。仅保存在本地 config.json。",
    },
    {
      key: "mailbox",
      label: "默认文件夹",
      type: "text",
      default: "INBOX",
      placeholder: "INBOX",
    },
  ],
  source: {
    types: ["imap_mail"],
    label: "IMAP 实时邮箱",
    description: "定时通过 TLS IMAP 轮询指定文件夹的未读或匹配条件邮件。",
    observe: "poll",
    sourceFields: [
      {
        key: "mailbox",
        label: "邮箱文件夹",
        type: "text",
        default: "INBOX",
        placeholder: "INBOX",
      },
      {
        key: "unseenOnly",
        label: "仅抓取未读邮件",
        type: "boolean",
        default: true,
      },
      {
        key: "fromFilter",
        label: "发件人过滤（可选）",
        type: "text",
        placeholder: "例如 billing@stripe.com",
      },
      {
        key: "subjectFilter",
        label: "主题关键词过滤（可选）",
        type: "text",
        placeholder: "例如 账单、告警",
      },
      {
        key: "maxItems",
        label: "单次最多抓取封数",
        type: "number",
        default: 15,
        min: 1,
        max: 50,
      },
    ],
    fetch: ({ source, config }) => fetchImapMailSourceItems(source, config),
  },
  tools: [
    {
      name: "imap_recent",
      label: "查 IMAP 最近邮件",
      description: "Fetch recent emails from the configured IMAP mailbox (unseen or all).",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          mailbox: { type: "string", description: "Mailbox folder name (default INBOX)" },
          unseenOnly: { type: "boolean", description: "Only return unseen messages (default true)" },
          limit: { type: "number", description: "Max emails (1-30, default 10)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const mailbox = str(args.mailbox) || str(context.config.mailbox) || "INBOX";
          const unseenOnly = args.unseenOnly === undefined ? true : Boolean(args.unseenOnly);
          const messages = await fetchImapMessages(
            { mailbox, unseenOnly, limit: clampInt(args.limit, 10, 1, 30) },
            context.config,
          );
          if (!messages.length) {
            return toolOk(`邮箱 ${mailbox} 当前没有符合条件的${unseenOnly ? "未读" : ""}邮件。`);
          }
          return toolOk(`IMAP 邮件（${mailbox}，共 ${messages.length} 封）：\n${messages.map(formatEmailLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "imap_search",
      label: "搜索 IMAP 邮件",
      description: "Search emails in IMAP mailbox by sender, subject, or body keyword.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          mailbox: { type: "string", description: "Mailbox folder name (default INBOX)" },
          from: { type: "string", description: "Sender filter" },
          subject: { type: "string", description: "Subject filter" },
          query: { type: "string", description: "Full-text keyword filter" },
          unseenOnly: { type: "boolean", description: "Only search unseen messages (default false)" },
          limit: { type: "number", description: "Max emails (1-30, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const from = str(args.from);
        const subject = str(args.subject);
        const query = str(args.query);
        if (!from && !subject && !query) {
          return toolFail("搜索邮件请至少提供发件人（from）、主题（subject）或正文关键词（query）之一。");
        }
        try {
          const mailbox = str(args.mailbox) || str(context.config.mailbox) || "INBOX";
          const messages = await fetchImapMessages(
            {
              mailbox,
              unseenOnly: Boolean(args.unseenOnly),
              fromFilter: from || undefined,
              subjectFilter: subject || undefined,
              query: query || undefined,
              limit: clampInt(args.limit, 15, 1, 30),
            },
            context.config,
          );
          if (!messages.length) return toolOk("未搜索到匹配的邮件。");
          return toolOk(`IMAP 搜索结果（共 ${messages.length} 封）：\n${messages.map(formatEmailLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【IMAP 实时邮箱插件】可用工具：imap_recent（查看最近或未读邮件）、imap_search（按发件人/主题/关键词检索邮件）。整理邮件时清晰列出主题、发件人、时间与关键行动项。",
  chatHint: "读取并搜索网易/QQ/Gmail/Outlook 等 IMAP 邮箱的实时邮件。",
  test: (context) => testImapMailConnection(context),
};

// Re-export PluginHttpError check helper if consumers want uniform handling
export { PluginHttpError };
