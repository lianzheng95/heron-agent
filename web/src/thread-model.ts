import type { Task } from "./types.js";

export interface DayGroup {
  key: string;
  label: string;
  tasks: Task[];
}

function stampOf(task: Task): number {
  const parsed = Date.parse(task.finishedAt ?? task.createdAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

function dayKey(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Case-insensitive search over title, summary and skip reason. */
export function filterTasks(tasks: Task[], query: string): Task[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return tasks;
  return tasks.filter((task) =>
    [task.title, task.summary, task.cancelReason, task.error, task.sourceName]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(needle)),
  );
}

/** Results finished after the user last opened this monitor. */
export function unreadTasks(tasks: Task[], seenAt?: string): Task[] {
  const seen = seenAt ? Date.parse(seenAt) : 0;
  const threshold = Number.isFinite(seen) ? seen : 0;
  return tasks.filter((task) => stampOf(task) > threshold);
}

/** Focus mode: unread only, then optionally narrowed by a search query. */
export function focusTasks(tasks: Task[], seenAt: string | undefined, query: string, unreadOnly: boolean): Task[] {
  const scoped = unreadOnly ? unreadTasks(tasks, seenAt) : tasks;
  return filterTasks(scoped, query);
}

/** Saved view, merged by topic: same item/title across monitors becomes one cluster. */
export function savedClusters(tasks: Task[]): ResultCluster[] {
  return clusterTasks(sortSaved(savedTasks(tasks), "manual"));
}

/** Bookmarked results, newest first — the saved view. */
export function savedTasks(tasks: Task[]): Task[] {
  return tasks.filter((task) => task.bookmarked).sort((left, right) => stampOf(right) - stampOf(left));
}

export type SavedSort = "manual" | "recent" | "oldest" | "monitor";

function savedStampOf(task: Task): number {
  const parsed = Date.parse(task.bookmarkedAt ?? task.finishedAt ?? task.createdAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Saved-view ordering; manual uses the persisted rank (0 = unranked, last). */
export function sortSaved(tasks: Task[], mode: SavedSort = "manual"): Task[] {
  const finishedDesc = (left: Task, right: Task) => stampOf(right) - stampOf(left);
  const list = [...tasks];
  switch (mode) {
    case "recent":
      return list.sort((left, right) => savedStampOf(right) - savedStampOf(left));
    case "oldest":
      return list.sort((left, right) => savedStampOf(left) - savedStampOf(right));
    case "monitor":
      return list.sort(
        (left, right) =>
          String(left.monitorId ?? "").localeCompare(String(right.monitorId ?? "")) || finishedDesc(left, right),
      );
    default:
      return list.sort((left, right) => {
        const leftRank = left.bookmarkRank && left.bookmarkRank > 0 ? left.bookmarkRank : Number.MAX_SAFE_INTEGER;
        const rightRank = right.bookmarkRank && right.bookmarkRank > 0 ? right.bookmarkRank : Number.MAX_SAFE_INTEGER;
        return leftRank - rightRank || finishedDesc(left, right);
      });
  }
}

/** Task ids referenced in chat ("结果 ID：…"), used for the discussed badge. */
export function discussedTaskIds(messages: Array<{ text: string }>): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const match of message.text.matchAll(/结果 ID：([A-Za-z0-9_-]+)/g)) ids.add(match[1]);
  }
  return ids;
}

/** Map taskId -> latest chatSessionId where that task was discussed. */
export function discussedTaskSessions(messages: Array<{ text: string; sessionId?: string }>): Map<string, string> {
  const map = new Map<string, string>();
  for (const message of messages) {
    if (!message.sessionId) continue;
    for (const match of message.text.matchAll(/结果 ID：([A-Za-z0-9_-]+)/g)) {
      map.set(match[1], message.sessionId);
    }
  }
  return map;
}

export interface ChatLike {
  role: string;
  text: string;
}

/**
 * One-line conclusion per discussed result: the first sentence of the
 * assistant reply that followed a user message referencing that result.
 */
export function buildChatNotes(messages: ChatLike[], max = 140): Map<string, string> {
  const notes = new Map<string, string>();
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message.role !== "user") continue;
    const ids = [...message.text.matchAll(/结果 ID：([A-Za-z0-9_-]+)/g)].map((match) => match[1]);
    if (!ids.length) continue;

    let reply = "";
    for (let next = index + 1; next < messages.length; next += 1) {
      const candidate = messages[next];
      if (candidate.role === "user") break;
      if (candidate.role === "assistant" && candidate.text.trim()) {
        reply = candidate.text;
        break;
      }
    }
    if (!reply) continue;

    const plain = reply
      .replace(/^\s*(?:#{1,6}\s+|[-*]\s+)/gm, "")
      .replace(/\s+/g, " ")
      .trim();
    // Skip filler openers like "我先看一下…" and take the first substantive sentence.
    const sentences = plain.split(/(?<=[。！？.!?])\s*/).filter(Boolean);
    const substantive = sentences.find((sentence) => !/^(好|好的|收到|稍等|我先|让我|我来|这就)/.test(sentence.trim()));
    const firstSentence = substantive ?? sentences[0] ?? plain;
    const note = firstSentence.length > max ? `${firstSentence.slice(0, max - 1)}…` : firstSentence;
    for (const id of ids) notes.set(id, note);
  }
  return notes;
}

/**
 * Append a chat conclusion to a monitor's judging criteria. Idempotent (the
 * same note is not added twice) and bounded so the intent stays usable.
 */
export function appendIntentNote(intent: string, note: string, max = 2_000): string {
  const clean = note.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!clean) return intent;
  if (intent.includes(clean)) return intent;
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 2_000;
  const line = `- 对话补充：${clean}`;
  const base = intent.trimEnd();
  if (!base) return line.slice(0, limit);
  const next = `${base}\n${line}`;
  if (next.length <= limit) return next;
  if (line.length >= limit) return line.slice(0, limit);
  const clippedBase = base.slice(0, Math.max(0, limit - line.length - 1)).trimEnd();
  return clippedBase ? `${clippedBase}\n${line}` : line;
}

function grams(text: string, size = 3): Set<string> {
  const clean = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const out = new Set<string>();
  if (clean.length < size) {
    if (clean) out.add(clean);
    return out;
  }
  for (let index = 0; index <= clean.length - size; index += 1) out.add(clean.slice(index, index + size));
  return out;
}

/** Character-trigram overlap; works for Chinese and English titles. */
export function titleSimilarity(left: string, right: string): number {
  const a = grams(left);
  const b = grams(right);
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

export interface ResultCluster {
  id: string;
  title: string;
  items: Task[];
  /** Monitor ids that produced this topic; the UI maps them to names. */
  monitors: string[];
}

/**
 * Merged view: tasks from every monitor, clustered when they refer to the same
 * item (same external id) or to near-identical titles.
 */
export function clusterTasks(tasks: Task[], threshold = 0.5): ResultCluster[] {
  const clusters: ResultCluster[] = [];
  for (const task of tasks) {
    const extId = task.externalId.trim();
    const existing = clusters.find(
      (cluster) =>
        (Boolean(extId) && cluster.items[0].externalId.trim() === extId) ||
        titleSimilarity(cluster.title, task.title) >= threshold,
    );
    if (existing) {
      existing.items.push(task);
      if (task.monitorId && !existing.monitors.includes(task.monitorId)) existing.monitors.push(task.monitorId);
      continue;
    }
    clusters.push({
      id: task.id,
      title: task.title,
      items: [task],
      monitors: task.monitorId ? [task.monitorId] : [],
    });
  }
  return clusters;
}

/**
 * Newest first, bucketed by local calendar day with human labels. Tasks are
 * grouped by when they finished (falling back to creation time).
 */
export function groupTasksByDay(tasks: Task[], now = new Date()): DayGroup[] {
  const sorted = [...tasks].sort((left, right) => stampOf(right) - stampOf(left));
  const today = dayKey(now);
  const yesterday = dayKey(new Date(now.getTime() - 86_400_000));
  const groups = new Map<string, DayGroup>();

  for (const task of sorted) {
    const stamp = stampOf(task);
    const date = new Date(stamp || now.getTime());
    const key = dayKey(date);
    const label =
      key === today
        ? "今天"
        : key === yesterday
          ? "昨天"
          : date.toLocaleDateString("zh-CN", { month: "long", day: "numeric", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric" });
    const existing = groups.get(key);
    if (existing) existing.tasks.push(task);
    else groups.set(key, { key, label, tasks: [task] });
  }

  return [...groups.values()];
}

/**
 * Decide whether a periodic `/api/bootstrap` refresh should replace the
 * in-memory chat transcript. Bootstrap always returns the latest session's
 * persisted messages, so overwriting unconditionally destroys older opened
 * sessions, blank "New Chat" drafts, and local slash-command output.
 */
export function shouldSyncBootstrapChat(options: {
  streaming: boolean;
  pendingNewChat: boolean;
  hasLocalSlash: boolean;
  activeSessionId?: string;
  bootstrapSessionId?: string;
}): boolean {
  if (options.streaming || options.pendingNewChat || options.hasLocalSlash) return false;
  if (options.activeSessionId && options.activeSessionId !== options.bootstrapSessionId) {
    return false;
  }
  return true;
}
