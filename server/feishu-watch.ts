/**
 * Always-on Feishu watcher.
 *
 * Heron's premise is that the control plane never sleeps, so "watch my Feishu"
 * cannot depend on a public callback URL: a laptop behind NAT has none. Instead
 * this poller walks the chats the bot belongs to and pushes every new message
 * into the same inbox a webhook would use. Nothing downstream knows the
 * difference — a Feishu message becomes a Monitor item like an arXiv paper.
 *
 * The cursor is per chat, in milliseconds, stored in SQLite: a restart resumes
 * where it stopped instead of replaying the last day of chat.
 */
import type { SourceItem } from "./types.js";
import type { Store } from "./store.js";
import type { FeishuChat, FeishuClient, FeishuMessage } from "./feishu.js";
import { messageToItem } from "./feishu.js";
import { bindingOf, displayNameFor } from "./identity.js";

export const FEISHU_DEFAULT_POLL_MS = 15_000;
/** Chat list changes rarely; one call per five minutes is plenty. */
export const FEISHU_CHAT_CACHE_MS = 5 * 60_000;
/** First start reads a small window, not the whole history. */
export const FEISHU_LOOKBACK_MS = 10 * 60_000;
const MAX_PAGES_PER_CHAT = 5;

export interface FeishuWatcherStatus {
  running: boolean;
  chats: number;
  lastPollAt?: string;
  lastEventAt?: string;
  lastError?: string;
}

export interface FeishuWatcherOptions {
  intervalMs?: number;
  chatCacheMs?: number;
  lookbackMs?: number;
  includeSelf?: boolean;
  watchChats?: string[];
  now?: () => number;
}

export interface FeishuWatcherDeps {
  store: Store;
  client: FeishuClient;
  /** The auto-managed `feishu` source id these items belong to. */
  sourceId: string;
  /** Same entry point webhooks use, so routing/dedupe/budget stay identical. */
  ingest: (sourceId: string, items: SourceItem[]) => unknown;
  /** Lets the owner mirror poll health into the source row. */
  onPoll?: (result: { error?: string }) => void;
}

const META_POLL_AT = "feishu:last_poll_at";
const META_EVENT_AT = "feishu:last_event_at";
const META_ERROR = "feishu:last_error";
const META_CHATS = "feishu:chat_count";

export class FeishuWatcher {
  private readonly deps: FeishuWatcherDeps;
  private readonly intervalMs: number;
  private readonly chatCacheMs: number;
  private readonly lookbackMs: number;
  private readonly includeSelf: boolean;
  private readonly watchChats: string[];
  private readonly now: () => number;

  private timer?: NodeJS.Timeout;
  private running = false;
  private inFlight = false;
  private chats: FeishuChat[] = [];
  private chatsFetchedAt = 0;
  private failures = 0;

  constructor(deps: FeishuWatcherDeps, options: FeishuWatcherOptions = {}) {
    this.deps = deps;
    this.intervalMs = Math.max(2_000, options.intervalMs ?? FEISHU_DEFAULT_POLL_MS);
    this.chatCacheMs = Math.max(0, options.chatCacheMs ?? FEISHU_CHAT_CACHE_MS);
    this.lookbackMs = Math.max(0, options.lookbackMs ?? FEISHU_LOOKBACK_MS);
    this.includeSelf = Boolean(options.includeSelf);
    this.watchChats = (options.watchChats ?? []).filter(Boolean);
    this.now = options.now ?? (() => Date.now());
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.tick();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  status(): FeishuWatcherStatus {
    const store = this.deps.store;
    return {
      running: this.running,
      chats: Number(store.db.getMeta(META_CHATS) ?? 0) || this.chats.length,
      lastPollAt: store.db.getMeta(META_POLL_AT) || undefined,
      lastEventAt: store.db.getMeta(META_EVENT_AT) || undefined,
      lastError: store.db.getMeta(META_ERROR) || undefined,
    };
  }

  /** One pass. Exposed so tests (and the "test connection" button) can drive it. */
  async pollOnce(): Promise<{ chats: number; newMessages: number }> {
    if (this.inFlight) return { chats: this.chats.length, newMessages: 0 };
    this.inFlight = true;
    const store = this.deps.store;
    let newMessages = 0;
    let failedChats = 0;
    let lastChatError: string | undefined;
    try {
      const chats = await this.resolveChats();
      for (const chat of chats) {
        try {
          newMessages += await this.pollChat(chat);
        } catch (error) {
          failedChats += 1;
          lastChatError = `${chat.name || chat.chatId}: ${errorText(error)}`;
          store.db.setMeta(META_ERROR, lastChatError);
        }
      }
      store.db.setMeta(META_POLL_AT, new Date(this.now()).toISOString());
      if (newMessages > 0) store.db.setMeta(META_EVENT_AT, new Date(this.now()).toISOString());
      if (!lastChatError) {
        store.db.setMeta(META_ERROR, "");
        this.failures = 0;
        this.deps.onPoll?.({});
      } else {
        // Back off when every polled chat fails so persistent 230027/rate-limit errors do not hammer Feishu.
        this.failures = chats.length > 0 && failedChats === chats.length ? this.failures + 1 : 0;
        this.deps.onPoll?.({ error: lastChatError });
      }
    } catch (error) {
      this.failures += 1;
      store.db.setMeta(META_ERROR, errorText(error));
      this.deps.onPoll?.({ error: errorText(error) });
    } finally {
      this.inFlight = false;
    }
    return { chats: this.chats.length, newMessages };
  }

  private async resolveChats(): Promise<FeishuChat[]> {
    if (this.watchChats.length) {
      // Respect chatCacheMs so renamed or newly joined allowlisted chats refresh periodically.
      if (this.chats.length && this.now() - this.chatsFetchedAt < this.chatCacheMs) {
        return this.chats.filter((chat) => this.watchChats.includes(chat.chatId));
      }
      this.chats = (await this.deps.client.listChats()).filter((chat) => this.watchChats.includes(chat.chatId));
      this.chatsFetchedAt = this.now();
      this.deps.store.db.setMeta(META_CHATS, String(this.chats.length));
      return this.chats;
    }
    if (this.chats.length && this.now() - this.chatsFetchedAt < this.chatCacheMs) return this.chats;
    this.chats = await this.deps.client.listChats();
    this.chatsFetchedAt = this.now();
    this.deps.store.db.setMeta(META_CHATS, String(this.chats.length));
    return this.chats;
  }

  private cursorKey(chatId: string): string {
    return `feishu:cursor:${chatId}`;
  }

  private async pollChat(chat: FeishuChat): Promise<number> {
    const store = this.deps.store;
    const key = this.cursorKey(chat.chatId);
    const stored = Number(store.db.getMeta(key) ?? 0);
    const hasValidStored = Number.isFinite(stored) && stored > 0;
    const startTime = hasValidStored ? stored : this.now() - this.lookbackMs;

    let newest = startTime;
    let sawFiniteTime = false;
    let ingested = 0;
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES_PER_CHAT; page += 1) {
      const result = await this.deps.client.listMessages(chat.chatId, {
        startTime,
        pageSize: 50,
        pageToken,
      });
      const items: SourceItem[] = [];
      for (const message of result.messages) {
        if (Number.isFinite(message.createTime) && message.createTime > 0) {
          newest = Math.max(newest, message.createTime);
          sawFiniteTime = true;
        }
        if (!this.includeSelf && message.senderType === "app") continue;
        if (store.hasSeen(this.deps.sourceId, message.messageId)) continue;
        // Best effort: without the contact scope this stays undefined and the
        // item keeps the raw open_id.
        if (!message.senderName && message.senderType !== "app" && message.senderId) {
          const lookup = this.deps.client.userName?.bind(this.deps.client);
          if (lookup) message.senderName = await lookup(message.senderId).catch(() => undefined);
        }
        const owner = this.deps.store.owner;
        const feishuBinding = bindingOf(owner, "feishu");
        const item = messageToItem(message, chat, {
          ownerOpenId: feishuBinding?.id,
          ownerName: displayNameFor(this.deps.store.account, owner, "feishu"),
        });
        if (item) items.push(item);
      }
      if (items.length) {
        this.deps.ingest(this.deps.sourceId, items);
        ingested += items.length;
      }
      if (!result.hasMore || !result.pageToken) break;
      pageToken = result.pageToken;
    }

    // +1ms only when a finite message timestamp arrived so empty polls never drift the cursor.
    if (sawFiniteTime) {
      store.db.setMeta(key, String(newest + 1));
    } else if (!hasValidStored) {
      store.db.setMeta(key, String(startTime));
    }
    return ingested;
  }

  /** Delay doubles on consecutive failures, capped at a minute. */
  private nextDelay(): number {
    if (!this.failures) return this.intervalMs;
    return Math.min(60_000, this.intervalMs * 2 ** Math.min(this.failures, 4));
  }

  private async tick(): Promise<void> {
    if (!this.running) return;
    try {
      await this.pollOnce();
    } finally {
      if (!this.running) return;
      this.timer = setTimeout(() => void this.tick(), this.nextDelay());
      this.timer.unref?.();
    }
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
