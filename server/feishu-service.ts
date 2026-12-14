/**
 * The Feishu capability as one object the rest of the control plane talks to.
 *
 * Owns three things so nothing else has to: the app credentials (config.json),
 * the long-lived client with its tenant-token cache, and the transport that
 * carries inbound messages. The transport is the Feishu **long connection**
 * (WebSocket) when it comes up, and the polling watcher otherwise — same inbox
 * either way, so the rest of the product never learns which one is running.
 */
import { randomInt } from "node:crypto";
import type { FeishuConfig, FeishuStatus, Source, SourceItem } from "./types.js";
import type { Store } from "./store.js";
import { FeishuClient, FeishuUnavailable, messageToItem, type FeishuMessage } from "./feishu.js";
import { bindingOf, displayNameFor } from "./identity.js";
import { FeishuWatcher } from "./feishu-watch.js";
import { FeishuWsClient, type FeishuWsOptions, type FeishuWsTransport } from "./feishu-ws.js";
import { recordActivity } from "./activity-journal.js";
import { log } from "./logger.js";

/** Stable id so a restart adopts the same inbox instead of creating duplicates. */
export const FEISHU_WATCH_SOURCE_ID = "src_feishu_watch";

const META_EVENT_AT = "feishu:last_event_at";
const META_VERIFY = "feishu:verify";
/** How long a verification code stays valid. */
const VERIFY_TTL_MS = 10 * 60_000;

export interface PendingVerification {
  code: string;
  createdAt: string;
  expiresAt: string;
}

export type FeishuIngest = (sourceId: string, items: SourceItem[]) => unknown;

export interface FeishuTestResult {
  ok: boolean;
  bot?: string;
  chats?: number;
  error?: string;
}

export interface FeishuServiceOptions {
  /** Test seam: replaces the real WebSocket transport. */
  wsFactory?: (options: FeishuWsOptions) => FeishuWsTransport;
  /** Test seam: replaces the real HTTP client. */
  clientFactory?: (credentials: { appId: string; appSecret: string }) => FeishuClient;
}

export class FeishuService {
  private readonly store: Store;
  private readonly ingest: FeishuIngest;
  private readonly wsFactory: (options: FeishuWsOptions) => FeishuWsTransport;
  private readonly clientFactory: (credentials: { appId: string; appSecret: string }) => FeishuClient;

  private clientValue?: FeishuClient;
  private clientSecret?: string;
  private watcher?: FeishuWatcher;
  private ws?: FeishuWsTransport;
  private transport: "ws" | "poll" | "off" = "off";
  private ready = false;
  private wsError?: string;
  /** Silent-socket watchdog state: a connected socket that delivers nothing. */
  private silentTimer?: NodeJS.Timeout;
  private silentStrikes = 0;
  private wsStartedAt = 0;
  /** Invalidates an in-flight transport start when the config changes again. */
  private generation = 0;
  private pending: Promise<void> = Promise.resolve();

  constructor(store: Store, ingest: FeishuIngest, options: FeishuServiceOptions = {}) {
    this.store = store;
    this.ingest = ingest;
    this.wsFactory = options.wsFactory ?? ((wsOptions) => new FeishuWsClient(wsOptions));
    this.clientFactory =
      options.clientFactory ??
      ((credentials) => new FeishuClient({ appId: credentials.appId, appSecret: credentials.appSecret }));
  }

  // ------------------------------------------------------------------- config

  config(): FeishuConfig {
    return this.store.config.feishu ?? {};
  }

  get configured(): boolean {
    const config = this.config();
    return Boolean(config.appId && config.appSecret);
  }

  /** The live client for this configuration, rebuilt when appId or appSecret changes. */
  client(): FeishuClient | undefined {
    const config = this.config();
    if (!config.appId || !config.appSecret) return undefined;
    if (!this.clientValue || this.clientValue.appId !== config.appId || this.clientSecret !== config.appSecret) {
      this.clientValue = this.clientFactory({ appId: config.appId, appSecret: config.appSecret });
      this.clientSecret = config.appSecret;
    }
    return this.clientValue;
  }

  private requireClient(): FeishuClient {
    const client = this.client();
    if (!client) {
      throw new FeishuUnavailable(
        "飞书还没配置：在「设置 → 飞书」里填入 App ID 和 App Secret（开放平台 → 凭证与基础信息）。",
      );
    }
    return client;
  }

  updateConfig(patch: Partial<FeishuConfig>, options: { start?: boolean } = {}): FeishuConfig {
    const next: FeishuConfig = { ...this.config(), ...patch };
    // Empty strings clear a field instead of storing a blank secret.
    for (const [key, value] of Object.entries(next) as Array<[keyof FeishuConfig, unknown]>) {
      if (typeof value === "string" && !value.trim()) delete next[key];
    }
    if (patch.watchChats) {
      next.watchChats = patch.watchChats.map((chat) => chat.trim()).filter(Boolean);
    }
    if (next.mode !== undefined && next.mode !== "auto" && next.mode !== "ws" && next.mode !== "poll") {
      next.mode = "auto";
    }
    if (next.pollMs !== undefined) {
      const parsed = typeof next.pollMs === "number" ? next.pollMs : Number(next.pollMs);
      if (Number.isFinite(parsed) && parsed > 0) next.pollMs = Math.max(2_000, Math.floor(parsed));
      else delete next.pollMs;
    }
    this.store.config.feishu = next;
    this.store.saveConfig();
    this.clientValue = undefined;
    this.clientSecret = undefined;
    if (options.start !== false) this.start();
    return next;
  }

  // ---------------------------------------------------------------- lifecycle

  /** Called at boot and after every config write. */
  start(): void {
    this.pending = this.bringUp().catch((error) => {
      log.warn("feishu_start_failed", { error: error instanceof Error ? error.message : String(error) });
    });
  }

  /** Tests and the settings page can await the transport decision. */
  async whenSettled(): Promise<void> {
    await this.pending;
  }

  private async bringUp(): Promise<void> {
    const generation = ++this.generation;
    await this.teardown();
    if (generation !== this.generation) return;
    const config = this.config();
    if (!this.configured || config.watchEnabled === false) {
      this.transport = "off";
      return;
    }
    const mode = config.mode ?? "auto";
    if (mode !== "poll") {
      const ok = await this.startLongConnection(generation);
      if (generation !== this.generation) return;
      if (ok) return;
      if (mode === "ws") {
        this.transport = "off";
        return;
      }
      log.warn("feishu_ws_fallback", { reason: this.wsError ?? "unknown" });
    }
    this.startPolling();
  }

  private async startLongConnection(generation: number): Promise<boolean> {
    const config = this.config();
    if (!config.appId || !config.appSecret) return false;
    const source = this.ensureSource();
    const ws = this.wsFactory({
      appId: config.appId,
      appSecret: config.appSecret,
      // FEISHU_WS_DEBUG=1 turns on the SDK log and a per-dispatch tap, which is
      // the only way to tell "nothing arrived" from "we dropped it".
      ...(process.env.FEISHU_WS_DEBUG === "1"
        ? { debug: true, onLog: (line: string) => log.info("feishu_ws_debug", { line }) }
        : {}),
      onMessage: (message) => this.handleMessage(source.id, message),
      onReady: () => {
        this.ready = true;
        this.wsError = undefined;
      },
      onDrop: (reason) => {
        this.ready = false;
        this.wsError = reason;
        this.store.db.setMeta("feishu:last_error", `长连接：${reason}`);
      },
      onReconnecting: () => {
        this.ready = false;
      },
    });
    this.ws = ws;
    this.transport = "ws";
    let ok = false;
    try {
      // 12s is long enough for a real handshake and short enough that a broken
      // endpoint falls back to polling before the user notices.
      ok = await ws.start(12_000);
    } catch (error) {
      this.wsError = error instanceof Error ? error.message : String(error);
    }
    if (generation !== this.generation) {
      await ws.stop().catch(() => undefined);
      return false;
    }
    if (ok) {
      this.ready = true;
      this.store.db.setMeta("feishu:last_error", "");
      log.info("feishu_ws_ready", { appId: config.appId });
      this.startSilentWatch();
      return true;
    }
    await ws.stop().catch(() => undefined);
    this.ws = undefined;
    this.transport = "off";
    this.wsError ??= "长连接没有建立（检查应用是否开启「长连接」事件订阅、网络是否允许 wss）";
    this.store.db.setMeta("feishu:last_error", this.wsError);
    return false;
  }

  private startPolling(): void {
    const watcher = this.ensureWatcher();
    watcher.start();
    this.transport = "poll";
    log.info("feishu_poll_started", { sourceId: FEISHU_WATCH_SOURCE_ID });
  }

  /** Both transports can stop and restart; the WS close is async by nature. */
  private async teardown(): Promise<void> {
    this.stopSilentWatch();
    const ws = this.ws;
    this.ws = undefined;
    this.ready = false;
    this.watcher?.stop();
    this.watcher = undefined;
    this.transport = "off";
    if (ws) await ws.stop().catch(() => undefined);
  }

  stop(): void {
    this.generation += 1;
    this.pending = this.teardown().catch(() => undefined);
  }

  private ensureWatcher(): FeishuWatcher {
    const source = this.ensureSource();
    const config = this.config();
    this.watcher ??= new FeishuWatcher(
      {
        store: this.store,
        client: this.requireClient(),
        sourceId: source.id,
        ingest: (sourceId, items) => {
          const result = this.ingest(sourceId, items);
          this.store.recordSourcePoll(sourceId, { at: new Date().toISOString() });
          for (const item of items) {
            recordActivity(this.store, {
              kind: "feishu_chat",
              source: "飞书消息",
              title: item.title || "收到飞书新消息",
              summary: item.abstract?.slice(0, 180),
              targetRef: item.externalId,
              url: item.url || undefined,
              dedupeKey: `feishu_msg:${item.externalId}`,
              occurredAt: item.publishedAt,
            });
          }
          return result;
        },
        onPoll: (result) => {
          this.store.recordSourcePoll(source.id, {
            at: new Date().toISOString(),
            ...(result.error ? { error: result.error } : {}),
          });
        },
      },
      {
        intervalMs: config.pollMs,
        watchChats: config.watchChats,
        includeSelf: config.includeSelf,
      },
    );
    return this.watcher;
  }

  /** One inbox for both transports. Dedupe is the Feishu message id. */
  private async handleMessage(sourceId: string, message: FeishuMessage): Promise<void> {
    // Logged before any filter: when "nothing arrives", the difference between
    // "Feishu never delivered" and "we dropped it" must be visible in the log.
    log.info("feishu_event", {
      messageId: message.messageId,
      chatId: message.chatId,
      msgType: message.msgType,
      senderType: message.senderType,
      textChars: message.text.length,
    });

    // A pending verification code is a control message, not content: whoever
    // sends it from their own Feishu account proves that account is theirs.
    const pending = this.pendingVerification();
    if (pending && message.senderType !== "app" && message.senderId) {
      // Match the 6-digit code only as a standalone digit run so an unrelated
      // order id or URL containing the digits cannot hijack owner verification.
      const codePattern = new RegExp(`(?<!\\d)${pending.code}(?!\\d)`);
      if (codePattern.test(message.text)) {
        if (!message.senderName) {
          message.senderName = await this.client()?.userName(message.senderId).catch(() => undefined);
        }
        this.store.bindIdentity({
          kind: "feishu",
          id: message.senderId,
          displayName: message.senderName,
          verified: true,
          method: "code",
          at: new Date().toISOString(),
        });
        this.store.db.setMeta(META_VERIFY, "");
        log.info("feishu_owner_verified", { openId: message.senderId, name: message.senderName });
        return;
      }
    }

    const config = this.config();
    if (!config.includeSelf && message.senderType === "app") {
      log.info("feishu_event_skipped", { messageId: message.messageId, reason: "self" });
      return;
    }
    if (config.watchChats?.length && !config.watchChats.includes(message.chatId)) {
      log.info("feishu_event_skipped", {
        messageId: message.messageId,
        chatId: message.chatId,
        reason: "chat_not_watched",
      });
      return;
    }
    if (this.store.hasSeen(sourceId, message.messageId)) {
      log.info("feishu_event_skipped", { messageId: message.messageId, reason: "duplicate" });
      return;
    }
    // "Who is asking" is part of the item: without it the monitor cannot tell
    // the user who mentioned them. A missing scope degrades to the open_id.
    if (!message.senderName && message.senderType !== "app" && message.senderId) {
      message.senderName = await this.client()?.userName(message.senderId).catch(() => undefined);
    }
    if (message.senderType !== "app" && message.senderId) {
      // The Settings page offers "this is me" for the last person who spoke.
      this.store.db.setMeta(
        "feishu:last_sender",
        JSON.stringify({
          openId: message.senderId,
          name: message.senderName,
          chatId: message.chatId,
          at: new Date().toISOString(),
        }),
      );
    }
    const owner = this.store.owner;
    const feishuBinding = bindingOf(owner, "feishu");
    const item = messageToItem(message, undefined, {
      ownerOpenId: feishuBinding?.id,
      ownerName: displayNameFor(this.store.account, owner, "feishu"),
    });
    if (!item) {
      log.info("feishu_event_skipped", { messageId: message.messageId, reason: "empty_text" });
      return;
    }
    this.ingest(sourceId, [item]);
    recordActivity(this.store, {
      kind: "feishu_chat",
      source: "飞书消息",
      title: item.title || "收到飞书新消息",
      summary: item.abstract?.slice(0, 180),
      targetRef: item.externalId,
      url: item.url || undefined,
      dedupeKey: `feishu_msg:${item.externalId}`,
      occurredAt: item.publishedAt,
    });
    this.store.db.setMeta(META_EVENT_AT, new Date().toISOString());
    this.store.recordSourcePoll(sourceId, { at: new Date().toISOString() });
  }

  /** The inbox these messages land in. Auto-created, adopted by id on restart. */
  ensureSource(): Source {
    const existing = this.store.getSource(FEISHU_WATCH_SOURCE_ID);
    if (existing) return existing;
    return this.store.addSource({
      id: FEISHU_WATCH_SOURCE_ID,
      name: "飞书（实时监听）",
      type: "feishu",
      config: { watch: true },
    });
  }

  // -------------------------------------------------------------------- status

  status(): FeishuStatus {
    const config = this.config();
    const watcher = this.watcher?.status();
    return {
      configured: this.configured,
      appId: config.appId,
      hasSecret: Boolean(config.appSecret),
      defaultChatId: config.defaultChatId,
      watching: this.transport === "poll" || (this.transport === "ws" && this.ready),
      transport: this.transport,
      mode: config.mode ?? "auto",
      connected: this.transport === "ws" && this.ready,
      lastPollAt: watcher?.lastPollAt,
      lastEventAt: this.store.db.getMeta(META_EVENT_AT) ?? watcher?.lastEventAt,
      lastError: this.wsError ?? watcher?.lastError,
      chats: watcher?.chats ?? 0,
    };
  }

  // -------------------------------------------------------------- silent socket

  /**
   * A long connection can be "connected" and still deliver nothing (event
   * subscription off, or configured for a callback URL instead). Reading the
   * chat tells us messages exist while zero events arrived — the only reliable
   * way to notice a silent socket.
   */
  private startSilentWatch(): void {
    this.stopSilentWatch();
    this.wsStartedAt = Date.now();
    this.silentStrikes = 0;
    this.silentTimer = setInterval(() => void this.checkSilentSocket(), 60_000);
    this.silentTimer.unref?.();
  }

  private stopSilentWatch(): void {
    if (this.silentTimer) clearInterval(this.silentTimer);
    this.silentTimer = undefined;
    this.silentStrikes = 0;
  }

  /** Two consecutive observations of "messages exist, no events" count as proof. */
  async checkSilentSocket(): Promise<boolean> {
    if (this.transport !== "ws") return false;
    const client = this.client();
    if (!client) return false;
    const config = this.config();
    const chatId =
      config.defaultChatId ??
      (await client
        .listChats()
        .then((chats) => chats[0]?.chatId)
        .catch(() => undefined));
    if (!chatId) return false;

    let newest = 0;
    try {
      const page = await client.listMessages(chatId, { pageSize: 5, sortType: "ByCreateTimeDesc" });
      const times = page.messages
        .filter((message) => message.senderType !== "app")
        .map((message) => message.createTime)
        .filter((t) => Number.isFinite(t) && t > 0);
      newest = times.length ? Math.max(...times) : 0;
    } catch {
      // Cannot read either: polling would not help, so stay quiet.
      return false;
    }
    // Anything at or after the moment this socket started listening, and after
    // the last event we did receive, is a message we should have seen.
    const since = Math.max(Date.parse(this.store.db.getMeta(META_EVENT_AT) ?? "") || 0, this.wsStartedAt);
    if (!newest || newest < since) {
      this.silentStrikes = 0;
      return false;
    }

    this.silentStrikes += 1;
    if (this.silentStrikes < 2) return false;

    const hint = "长连接已连接但收不到事件：检查开放平台「事件订阅」是否添加了 im.message.receive_v1 并选了「使用长连接」，以及是否已创建版本发布";
    if (config.mode === "ws") {
      this.wsError = `${hint}（当前锁定为只用长连接，不会自动回退）`;
      this.store.db.setMeta("feishu:last_error", this.wsError);
      this.silentStrikes = 0;
      return false;
    }

    this.wsError = `${hint}；已自动切换为轮询`;
    this.store.db.setMeta("feishu:last_error", this.wsError);
    log.warn("feishu_ws_silent_fallback", { chatId });
    this.stopSilentWatch();
    await this.teardown();
    this.startPolling();
    return true;
  }

  // --------------------------------------------------------------- verification

  /**
   * Start proving that a Feishu account is the owner's.
   *
   * The code is *shown in Heron* and must be sent back from the Feishu account
   * being claimed. That proves possession of the account without needing the
   * bot to be able to message first, and it also tells us the open_id for free.
   */
  startVerification(): PendingVerification {
    const code = String(randomInt(100_000, 1_000_000));
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + VERIFY_TTL_MS).toISOString();
    this.store.db.setMeta(META_VERIFY, JSON.stringify({ code, createdAt, expiresAt }));
    return { code, createdAt, expiresAt };
  }

  pendingVerification(): PendingVerification | undefined {
    const raw = this.store.db.getMeta(META_VERIFY);
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw) as PendingVerification;
      if (typeof parsed.code !== "string" || !/^\d{6}$/.test(parsed.code)) {
        this.store.db.setMeta(META_VERIFY, "");
        return undefined;
      }
      const expiresMs = Date.parse(parsed.expiresAt);
      if (!Number.isFinite(expiresMs) || expiresMs < Date.now()) {
        this.store.db.setMeta(META_VERIFY, "");
        return undefined;
      }
      return parsed;
    } catch {
      return undefined;
    }
  }

  cancelVerification(): void {
    this.store.db.setMeta(META_VERIFY, "");
  }

  /** Credentials probe used by the Settings "test" button. */
  async test(): Promise<FeishuTestResult> {
    try {
      const client = this.requireClient();
      const bot = await client.botInfo();
      const chats = await client.listChats();
      return { ok: true, bot: bot.name, chats: chats.length };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Permission diagnosis: connected is not the same as allowed to read.
   *
   * Feishu happily lets a bot join a group and connect a socket while refusing
   * to hand it the messages (230027). This answers "why is nothing arriving"
   * with the actual scope that is missing.
   */
  async diagnose(): Promise<{
    ok: boolean;
    bot?: string;
    chats: number;
    canReadMessages: boolean;
    error?: string;
    hint?: string;
  }> {
    try {
      const client = this.requireClient();
      const bot = await client.botInfo();
      const chats = await client.listChats();
      const chatId = this.config().defaultChatId ?? chats[0]?.chatId;
      if (!chatId) {
        return { ok: true, bot: bot.name, chats: 0, canReadMessages: false, hint: "机器人还不在任何会话里" };
      }
      try {
        await client.listMessages(chatId, { startTime: Date.now() - 60 * 60_000, pageSize: 1 });
        return { ok: true, bot: bot.name, chats: chats.length, canReadMessages: true };
      } catch (error) {
        return {
          ok: false,
          bot: bot.name,
          chats: chats.length,
          canReadMessages: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    } catch (error) {
      return { ok: false, chats: 0, canReadMessages: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async listChats(): Promise<Array<{ chatId: string; name: string; description?: string }>> {
    const chats = await this.requireClient().listChats();
    return chats.map((chat) => ({ chatId: chat.chatId, name: chat.name, description: chat.description }));
  }

  /** Delivery path shared by the outbox and the `feishu_send_message` tool. */
  async sendText(chatId: string | undefined, text: string): Promise<{ chatId: string; messageId: string }> {
    const target = chatId || this.config().defaultChatId;
    if (!target) {
      throw new FeishuUnavailable("没有指定飞书会话，也没有设置默认会话：在「设置 → 飞书」里选一个默认群。");
    }
    const messageId = await this.requireClient().sendText(target, text);
    return { chatId: target, messageId };
  }

  /**
   * Answer inside the thread of an existing message.
   *
   * This is what makes a result look like a reply to the question instead of a
   * loose message dropped into the group.
   */
  async replyToMessage(messageId: string, text: string): Promise<{ messageId: string }> {
    const created = await this.requireClient().replyText(messageId, text);
    return { messageId: created };
  }

  /** Manual catch-up pull; works in both transports (dedupe makes it safe). */
  async pollOnce(): Promise<{ chats: number; newMessages: number }> {
    if (!this.configured) return { chats: 0, newMessages: 0 };
    return this.ensureWatcher().pollOnce();
  }
}
