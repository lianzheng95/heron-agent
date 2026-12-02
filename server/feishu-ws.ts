/**
 * Feishu long connection (WebSocket) transport.
 *
 * The official SDK owns the handshake, the protobuf framing, the ping/pong and
 * the reconnect loop; this module only maps `im.message.receive_v1` payloads
 * into the same `FeishuMessage` shape the poller produces, so everything
 * downstream (dedupe, inbox, routing) is transport-agnostic.
 *
 * The SDK is imported dynamically: Heron must still boot (and fall back to
 * polling) if the package is missing or cannot be loaded in this environment.
 */
import type { FeishuMessage } from "./feishu.js";
import { messageText, parseMentions } from "./feishu.js";

export interface FeishuWsTransport {
  /** Resolves true once the first connection is ready, false on failure/timeout. */
  start(timeoutMs?: number): Promise<boolean>;
  stop(): Promise<void>;
  readonly connected: boolean;
}

export interface FeishuWsOptions {
  appId: string;
  appSecret: string;
  domain?: string;
  /** Called for every inbound message event; must stay fast (3s budget). */
  onMessage: (message: FeishuMessage) => void | Promise<void>;
  onReady?: () => void;
  onDrop?: (reason: string) => void;
  onReconnecting?: () => void;
  /** Feed debug lines (SDK logs and raw dispatch payloads) into the host log. */
  onLog?: (line: string) => void;
  /** Verbose SDK logging; on by default when an onLog sink is provided. */
  debug?: boolean;
}

/** Event type + a bounded JSON dump, for deciding whether a frame ever arrived. */
export function describePayload(payload: unknown): string {
  try {
    const record = payload as Record<string, unknown> | undefined;
    const header = record?.header as Record<string, unknown> | undefined;
    const schema = record?.schema as Record<string, unknown> | undefined;
    const type = String(header?.event_type ?? schema?.event_type ?? record?.type ?? "unknown");
    return `${type} ${JSON.stringify(payload).slice(0, 400)}`;
  } catch {
    return "unserialisable payload";
  }
}/** The `event` body the SDK hands a `im.message.receive_v1` handler. */
export interface FeishuMessageEvent {
  message?: {
    message_id?: string;
    chat_id?: string;
    create_time?: string | number;
    msg_type?: string;
    content?: string;
    parent_id?: string;
    thread_id?: string;
    mentions?: unknown;
  };
  sender?: {
    sender_type?: string;
    sender_id?: { open_id?: string; user_id?: string; union_id?: string };
  };
}

/**
 * Pure mapping, exported so the Ws payload contract is testable without a
 * socket. Unknown message types still produce an item with a placeholder.
 */
export function messageFromEvent(event: FeishuMessageEvent): FeishuMessage | undefined {
  const message = event?.message;
  const messageId = typeof message?.message_id === "string" ? message.message_id.trim() : "";
  if (!message || !messageId) return undefined;
  const msgType = message.msg_type ?? "text";
  const parsed = parseMentions(message.mentions, messageText(msgType, message.content));
  const rawTime = Number(message.create_time ?? 0);
  const createTime = Number.isFinite(rawTime) && rawTime >= 0 ? rawTime : 0;
  const senderId =
    event.sender?.sender_id?.open_id ||
    event.sender?.sender_id?.user_id ||
    event.sender?.sender_id?.union_id ||
    undefined;
  return {
    messageId,
    chatId: message.chat_id ?? "",
    createTime,
    msgType,
    text: parsed.text,
    senderType: event.sender?.sender_type,
    senderId,
    mentions: parsed.mentions,
    mentionAll: parsed.mentionAll,
    parentId: message.parent_id || undefined,
    threadId: message.thread_id || undefined,
  };
}

export class FeishuWsClient implements FeishuWsTransport {
  private readonly options: FeishuWsOptions;
  private ws: any;
  private ready = false;
  private stopped = false;

  constructor(options: FeishuWsOptions) {
    this.options = options;
  }

  private log(line: string): void {
    this.options.onLog?.(line.slice(0, 600));
  }

  get connected(): boolean {
    return this.ready && !this.stopped;
  }

  async start(timeoutMs = 20_000): Promise<boolean> {
    this.stopped = false;
    try {
      const module = (await import("@larksuiteoapi/node-sdk")) as Record<string, any>;
      const sdk = (module.default ?? module) as Record<string, any>;
      if (typeof sdk.WSClient !== "function" || typeof sdk.EventDispatcher !== "function") {
        this.options.onDrop?.("飞书 SDK 不提供 WSClient（版本过旧）");
        return false;
      }

      const dispatcher = new sdk.EventDispatcher({
        loggerLevel: sdk.LoggerLevel?.warn ?? 2,
      }).register({
        "im.message.receive_v1": async (data: FeishuMessageEvent) => {
          const message = messageFromEvent(data);
          // Never throw out of the handler: the SDK would treat it as a failed
          // delivery and redeliver the same event.
          if (!message) return;
          try {
            await this.options.onMessage(message);
          } catch (error) {
            this.options.onDrop?.(`事件处理失败：${error instanceof Error ? error.message : String(error)}`);
          }
        },
      });

      // Tap every dispatch, including event types we do not handle: without it
      // "zero events" cannot be distinguished from "events we ignored".
      const originalInvoke = dispatcher.invoke?.bind(dispatcher);
      if (originalInvoke) {
        dispatcher.invoke = async (payload: unknown) => {
          this.log(`dispatch ${describePayload(payload)}`);
          return originalInvoke(payload);
        };
      }

      const debug = Boolean(this.options.debug || this.options.onLog);
      const logger = debug && this.options.onLog
        ? {
            debug: (...args: unknown[]) => this.log(`sdk debug ${args.join(" ")}`),
            info: (...args: unknown[]) => this.log(`sdk info ${args.join(" ")}`),
            warn: (...args: unknown[]) => this.log(`sdk warn ${args.join(" ")}`),
            error: (...args: unknown[]) => this.log(`sdk error ${args.join(" ")}`),
            trace: (...args: unknown[]) => this.log(`sdk trace ${args.join(" ")}`),
          }
        : undefined;

      this.ws = new sdk.WSClient({
        appId: this.options.appId,
        appSecret: this.options.appSecret,
        ...(this.options.domain ? { domain: this.options.domain } : {}),
        loggerLevel: debug ? (sdk.LoggerLevel?.debug ?? 3) : (sdk.LoggerLevel?.warn ?? 2),
        ...(logger ? { logger } : {}),
        onReady: () => {
          this.ready = true;
          this.options.onReady?.();
        },
        onError: (error: Error) => {
          this.ready = false;
          this.options.onDrop?.(error?.message || "长连接失败");
        },
        onReconnecting: () => {
          this.ready = false;
          this.options.onReconnecting?.();
        },
        onReconnected: () => {
          this.ready = true;
          this.options.onReady?.();
        },
      });

      const started = this.ws.start({ eventDispatcher: dispatcher });
      Promise.resolve(started).catch((error: unknown) => {
        this.ready = false;
        this.options.onDrop?.(error instanceof Error ? error.message : String(error));
      });

      // `start` only schedules the loop; "ready" is the signal that the socket
      // actually authenticated, which is what makes the transport usable.
      const ok = await this.waitReady(timeoutMs);
      // A connection that never came up must not keep retrying behind our back.
      if (!ok) await this.stop();
      return ok;
    } catch (error) {
      this.options.onDrop?.(error instanceof Error ? error.message : String(error));
      await this.stop();
      return false;
    }
  }

  private waitReady(timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const deadline = Date.now() + timeoutMs;
      const check = () => {
        if (this.ready) return resolve(true);
        if (this.stopped || Date.now() >= deadline) return resolve(false);
        setTimeout(check, 200);
      };
      check();
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.ready = false;
    const ws = this.ws;
    this.ws = undefined;
    if (!ws) return;
    try {
      await Promise.resolve(ws.close?.());
    } catch {
      // closing a dead socket is not an error worth surfacing
    }
  }
}
