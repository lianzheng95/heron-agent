import type { EventRecord, EventStatus, Task } from "./types.js";
import type { Store } from "./store.js";

export interface SearchMessage {
  id: string;
  sessionId: string;
  sessionTitle: string;
  role: string;
  text: string;
  createdAt: string;
}

export interface SearchResults {
  query: string;
  tasks: Task[];
  events: EventRecord[];
  messages: SearchMessage[];
}

/**
 * Escape the LIKE metacharacters so a search for `%` or `_` means the literal
 * character, not a wildcard. `!` is declared with ESCAPE in the queries below.
 */
function likePattern(query: string): string {
  return `%${query.replace(/[!%_]/g, "!$&")}%`;
}

interface SearchTaskRow {
  id: string;
}

interface SearchEventRow {
  id: string;
  sourceId: string;
  dedupeKey: string;
  title: string;
  url: string;
  abstract: string | null;
  publishedAt: string | null;
  receivedAt: string;
  status: EventStatus;
  routedCount: number;
}

/**
 * One search box over both sides of the app: stored results (title/summary/
 * skip reason) and the inbox (title/abstract). Bounded and side-effect free.
 * All three queries escape LIKE metacharacters: searching `%` used to return
 * every row in every store.
 */
export function searchAll(store: Store, rawQuery: string, limit = 15): SearchResults {
  const query = rawQuery.trim().slice(0, 100);
  if (!query) return { query: "", tasks: [], events: [], messages: [] };
  const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.min(100, Math.max(1, Math.floor(limit))) : 15;
  const pattern = likePattern(query);
  const messages = store.db.all<SearchMessage>(
    `SELECT m.id, m.session_id AS sessionId, s.title AS sessionTitle, m.role, m.text, m.created_at AS createdAt
       FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
      WHERE m.text LIKE ? ESCAPE '!' ORDER BY m.created_at DESC LIMIT ?`,
    pattern,
    safeLimit,
  );
  const tagSearch = query.includes(":");
  const taskRows = tagSearch
    ? store.db.all<SearchTaskRow>(
        `SELECT id FROM tasks
          WHERE title LIKE ? ESCAPE '!'
             OR summary LIKE ? ESCAPE '!'
             OR cancel_reason LIKE ? ESCAPE '!'
             OR instruction LIKE ? ESCAPE '!'
             OR provenance_tags_json LIKE ? ESCAPE '!'
          ORDER BY created_at DESC LIMIT ?`,
        pattern,
        pattern,
        pattern,
        pattern,
        pattern,
        safeLimit,
      )
    : store.db.all<SearchTaskRow>(
        `SELECT id FROM tasks
          WHERE title LIKE ? ESCAPE '!'
             OR summary LIKE ? ESCAPE '!'
             OR cancel_reason LIKE ? ESCAPE '!'
             OR instruction LIKE ? ESCAPE '!'
          ORDER BY created_at DESC LIMIT ?`,
        pattern,
        pattern,
        pattern,
        pattern,
        safeLimit,
      );
  const eventRows = store.db.all<SearchEventRow>(
    `SELECT id, source_id AS sourceId, dedupe_key AS dedupeKey, title, url, abstract,
            published_at AS publishedAt, received_at AS receivedAt, status, routed_count AS routedCount
       FROM events
      WHERE title LIKE ? ESCAPE '!' OR abstract LIKE ? ESCAPE '!'
      ORDER BY received_at DESC LIMIT ?`,
    pattern,
    pattern,
    safeLimit,
  );
  return {
    query,
    tasks: taskRows.map((row) => store.getTask(row.id)).filter((task): task is Task => Boolean(task)),
    events: eventRows.map((row) => ({
      id: row.id,
      sourceId: row.sourceId,
      dedupeKey: row.dedupeKey,
      title: row.title,
      url: row.url,
      abstract: row.abstract ?? undefined,
      publishedAt: row.publishedAt ?? undefined,
      receivedAt: row.receivedAt,
      status: row.status,
      routedCount: row.routedCount,
    })),
    messages,
  };
}
