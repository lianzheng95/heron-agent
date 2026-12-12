/**
 * Cross-window chat-sentiment signals for the desktop pet.
 *
 * The pet lives in its own transparent Electron window (`/?mode=pet`) while the
 * user may be chatting in the main window. When the user's text praises or
 * scolds Heron, both windows should make the pet react (`praise` / `scold`
 * scenes). This module is the tiny transport between them:
 *
 * - `notifyPetChatSentiment(text)` classifies the text and, on a hit, publishes
 *   the sentiment.
 * - `publishPetChatSentiment(kind)` broadcasts over `BroadcastChannel` *and*
 *   mirrors the message into `localStorage` (the `storage` event is the durable
 *   same-origin fallback), plus a same-window `CustomEvent` so the pet window
 *   hears its own chat input immediately.
 * - `subscribePetChatSignals(handler)` de-duplicates the message ids that can
 *   arrive through more than one transport.
 *
 * The module is safe in a plain browser (non-Electron) and never throws when
 * `BroadcastChannel`/`localStorage` are unavailable (private mode).
 */

export type PetChatSentiment = "praise" | "scold";

/** 表扬词：命中后播放 `praise` 场景（谢谢/厉害/可爱/棒/喜欢…）。 */
export const PET_PRAISE_KEYWORDS: readonly string[] = ["谢谢", "感谢", "厉害", "可爱", "棒", "喜欢"];

/** 批评词：命中后播放 `scold` 场景（不对/笨/烦/失望/讨厌…）。 */
export const PET_SCOLD_KEYWORDS: readonly string[] = ["不对", "笨", "烦", "失望", "讨厌"];

const SIGNAL_STORAGE_KEY = "heron:pet:chat-signal";
const SIGNAL_CHANNEL_NAME = "heron-pet-chat-signals";
const SIGNAL_EVENT_NAME = "heron:pet-chat-signal";
const SIGNAL_DEDUPE_LIMIT = 24;
const SIGNAL_MESSAGE_TTL_MS = 60_000;

interface PetChatSignalMessage {
  id: string;
  kind: PetChatSentiment;
  at: number;
}

/** Index of the earliest matching keyword, or -1 when none hit. */
function earliestKeywordIndex(text: string, keywords: readonly string[]): number {
  let earliest = -1;
  for (const keyword of keywords) {
    const index = text.indexOf(keyword);
    if (index < 0) continue;
    if (earliest < 0 || index < earliest) earliest = index;
  }
  return earliest;
}

/** Classifies one user chat message; `null` means "leave the pet alone". */
export function classifyPetChatSentiment(text: string): PetChatSentiment | null {
  const value = String(text ?? "").trim();
  if (!value) return null;
  const praiseIndex = earliestKeywordIndex(value, PET_PRAISE_KEYWORDS);
  const scoldIndex = earliestKeywordIndex(value, PET_SCOLD_KEYWORDS);
  if (praiseIndex < 0 && scoldIndex < 0) return null;
  if (praiseIndex < 0) return "scold";
  if (scoldIndex < 0) return "praise";
  return praiseIndex <= scoldIndex ? "praise" : "scold";
}

let channel: BroadcastChannel | null = null;
let channelUnavailable = false;

function getSignalChannel(): BroadcastChannel | null {
  if (channelUnavailable || typeof BroadcastChannel === "undefined") return null;
  try {
    channel ??= new BroadcastChannel(SIGNAL_CHANNEL_NAME);
  } catch {
    channelUnavailable = true;
    return null;
  }
  return channel;
}

function makeSignalId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function dispatchSignalLocally(message: PetChatSignalMessage): void {
  try {
    window.dispatchEvent(new CustomEvent<PetChatSignalMessage>(SIGNAL_EVENT_NAME, { detail: message }));
  } catch {
    // CustomEvent is unavailable in exotic test environments; cross-window
    // transports still deliver the signal.
  }
}

/** Broadcasts one praise/scold signal to every same-origin window (including this one). */
export function publishPetChatSentiment(kind: PetChatSentiment): void {
  const at = Date.now();
  const message: PetChatSignalMessage = { id: makeSignalId(), kind, at };
  getSignalChannel()?.postMessage(message);
  try {
    window.localStorage.setItem(SIGNAL_STORAGE_KEY, JSON.stringify(message));
  } catch {
    // Quota / privacy-mode failures are fine: BroadcastChannel still delivers.
  }
  dispatchSignalLocally(message);
}

/** Classifies user text and publishes only when a praise/scold keyword hits. */
export function notifyPetChatSentiment(text: string): PetChatSentiment | null {
  const kind = classifyPetChatSentiment(text);
  if (kind) publishPetChatSentiment(kind);
  return kind;
}

/**
 * Subscribes to praise/scold signals from any window. Returns an unsubscribe
 * function; messages are de-duplicated by id because each publish travels over
 * up to three transports.
 */
export function subscribePetChatSignals(handler: (kind: PetChatSentiment) => void): () => void {
  const seen = new Set<string>();
  const deliver = (message: unknown): void => {
    if (!message || typeof message !== "object") return;
    const candidate = message as Partial<PetChatSignalMessage>;
    if (typeof candidate.id !== "string" || (candidate.kind !== "praise" && candidate.kind !== "scold")) return;
    if (typeof candidate.at === "number" && Math.abs(Date.now() - candidate.at) > SIGNAL_MESSAGE_TTL_MS) return;
    if (seen.has(candidate.id)) return;
    seen.add(candidate.id);
    if (seen.size > SIGNAL_DEDUPE_LIMIT) {
      const oldest = seen.values().next().value;
      if (oldest) seen.delete(oldest);
    }
    handler(candidate.kind);
  };

  const signalChannel = getSignalChannel();
  const onChannelMessage = (event: MessageEvent): void => deliver(event.data);
  signalChannel?.addEventListener("message", onChannelMessage);

  const onStorage = (event: StorageEvent): void => {
    if (event.key !== SIGNAL_STORAGE_KEY || !event.newValue) return;
    try {
      deliver(JSON.parse(event.newValue) as unknown);
    } catch {
      // Ignore malformed mirrored messages.
    }
  };
  const onLocal = (event: Event): void => deliver((event as CustomEvent<unknown>).detail);

  window.addEventListener("storage", onStorage);
  window.addEventListener(SIGNAL_EVENT_NAME, onLocal as EventListener);

  return () => {
    signalChannel?.removeEventListener("message", onChannelMessage);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(SIGNAL_EVENT_NAME, onLocal as EventListener);
  };
}
