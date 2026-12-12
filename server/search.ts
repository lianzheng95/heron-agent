import type { EventRecord, EventStatus, Task } from "./types.js";
import type { Store } from "./store.js";
import type { OfficeAppId } from "./apps/types.js";

export interface SearchMessage {
  id: string;
  sessionId: string;
  sessionTitle: string;
  role: string;
  text: string;
  createdAt: string;
}

/**
 * One online document / sheet / deck surfaced by the global search box.
 *
 * The row is deliberately a lean projection of the suite's `OfficeSearchHit`:
 * the top-bar search only needs enough to render a result and route to the
 * editor (`app` + `id`), not the full office item (revision, meta, folder…).
 * `trashed` is pinned to `false` because every app search hook only returns
 * live content; the field makes that contract explicit for clients.
 */
export interface SearchOfficeHit {
  app: OfficeAppId;
  id: string;
  title: string;
  icon: string;
  preview?: string;
  snippet?: string;
  updatedAt: string;
  starred: boolean;
  trashed: false;
}

export interface SearchResults {
  query: string;
  tasks: Task[];
  events: EventRecord[];
  messages: SearchMessage[];
  /**
   * Office-suite hits. Optional for backward compatibility: a caller that does
   * not inject an office searcher keeps the pre-v0.27 response shape, while
   * `/api/search` always fills it (possibly with an empty array).
   */
  office?: SearchOfficeHit[];
}

/** Bound on the office block in the global search response. */
export const DEFAULT_OFFICE_SEARCH_LIMIT = 8;

/**
 * A lookup injected by the HTTP layer. `search.ts` deliberately does not import
 * the office suite (or its SQLite database): the route owns that wiring, so the
 * control-plane search stays free of office side effects when it is called
 * directly from tests or other modules.
 */
export type SearchOfficeSource = (query: string, limit: number) => SearchOfficeHit[];

export interface SearchAllOptions {
  /** Injected office-suite lookup; when omitted `office` is not present in the result. */
  office?: SearchOfficeSource;
  /** Max office hits (clamped to 1..20, default 8). */
  officeLimit?: number;
}

function clampOfficeLimit(limit: number | undefined): number {
  return Number.isFinite(limit) && typeof limit === "number" && limit > 0
    ? Math.min(20, Math.max(1, Math.floor(limit)))
    : DEFAULT_OFFICE_SEARCH_LIMIT;
}

/** Run the injected office lookup; a broken office layer must never fail search. */
function safeOfficeHits(options: SearchAllOptions, query: string, limit: number): SearchOfficeHit[] {
  if (!options.office) return [];
  try {
    const hits = options.office(query, limit);
    return Array.isArray(hits) ? hits : [];
  } catch {
    return [];
  }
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
 *
 * `options.office` optionally adds the office-suite block (v0.27.0); without it
 * the returned shape is byte-for-byte the legacy one (existing callers and
 * tests depend on that).
 */
export function searchAll(
  store: Store,
  rawQuery: string,
  limit = 15,
  options: SearchAllOptions = {},
): SearchResults {
  const query = rawQuery.trim().slice(0, 100);
  if (!query) {
    return options.office
      ? { query: "", tasks: [], events: [], messages: [], office: [] }
      : { query: "", tasks: [], events: [], messages: [] };
  }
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
  const results: SearchResults = {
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
  if (options.office) results.office = safeOfficeHits(options, query, clampOfficeLimit(options.officeLimit));
  return results;
}
