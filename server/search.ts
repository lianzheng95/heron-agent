import { queryEvents } from "./events.js";
import type { EventRecord, Task } from "./types.js";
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
 * One search box over both sides of the app: stored results (title/summary/
 * skip reason) and the inbox (title/abstract). Bounded and side-effect free.
 */
export function searchAll(store: Store, rawQuery: string, limit = 15): SearchResults {
  const query = rawQuery.trim().slice(0, 100);
  if (!query) return { query: "", tasks: [], events: [], messages: [] };
  const pattern = `%${query}%`;
  const messages = store.db.all<SearchMessage>(
    `SELECT m.id, m.session_id AS sessionId, s.title AS sessionTitle, m.role, m.text, m.created_at AS createdAt
       FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
      WHERE m.text LIKE ? ORDER BY m.created_at DESC LIMIT ?`,
    pattern,
    limit,
  );
  return {
    query,
    tasks: store.searchTasks(query, limit),
    events: queryEvents(store, { q: query, limit }).events,
    messages,
  };
}
