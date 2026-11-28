import type {
  ArchiveFile,
  Bootstrap,
  ChatMessage,
  ChatSession,
  Digest,
  EventRecord,
  IntentHistoryEntry,
  MemoryDoc,
  Monitor,
  MonitorTemplate,
  OutboxMessage,
  RelatedTask,
  RunRecord,
  Schedule,
  ScheduleFrequency,
  SearchResults,
  SourceHealth,
  SystemStatus,
  Task,
  ToolCallRecord,
  VolumePolicy,
} from "./types";

const USER_STORAGE_KEY = "alwayson:user";

let currentUser: string | null = null;

/** The signed-in local username; null means the login screen is showing. */
export function getCurrentUser(): string | null {
  if (currentUser) return currentUser;
  try {
    currentUser = localStorage.getItem(USER_STORAGE_KEY) || null;
  } catch {
    currentUser = null;
  }
  return currentUser;
}

export function setCurrentUser(username: string | null): void {
  currentUser = username;
  try {
    if (username) localStorage.setItem(USER_STORAGE_KEY, username);
    else localStorage.removeItem(USER_STORAGE_KEY);
  } catch {
    // storage can be unavailable in private modes; the in-memory user still works
  }
}

function userHeaders(): Record<string, string> {
  const user = getCurrentUser();
  return user ? { "x-user": encodeURIComponent(user) } : {};
}

/** Error that keeps the HTTP status so callers can react to 401 (logout). */
export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/**
 * Download a file through fetch instead of an `<a href>`.
 *
 * Every API request carries identity in the `x-user` header; a plain link
 * navigation cannot, so export/config downloads used to fail with 401 while the
 * rest of the page looked signed in.
 */
export async function downloadFile(url: string, fallbackName = "alwayson-export.txt"): Promise<void> {
  const response = await fetch(url, { headers: userHeaders() });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const parsed = (await response.json()) as { error?: unknown };
      if (typeof parsed?.error === "string") message = parsed.error;
    } catch {
      // keep the status message
    }
    throw new ApiError(message, response.status);
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  const name = match ? decodeURIComponent(match[1]) : fallbackName;
  const href = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = name;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(href);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", ...userHeaders(), ...(init?.headers ?? {}) },
  });
  if (!response.ok) {
    const body = await response.text();
    let message = body;
    try {
      const parsed = JSON.parse(body) as { error?: unknown };
      if (typeof parsed?.error === "string") message = parsed.error;
    } catch {
      // not JSON; keep the raw body
    }
    throw new ApiError(message || `HTTP ${response.status}`, response.status);
  }
  return (await response.json()) as T;
}

export interface LoginResult {
  username: string;
  created: boolean;
}

/** Login is registration: a brand-new username is created on the spot. */
export async function login(username: string): Promise<LoginResult> {
  const body = await request<{ ok: boolean; username: string; created: boolean }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username }),
  });
  setCurrentUser(body.username);
  return { username: body.username, created: body.created };
}

/** Returns the canonical current username, or null when the session is invalid. */
export async function getMe(): Promise<string | null> {
  try {
    const body = await request<{ ok: boolean; username: string }>("/api/auth/me");
    setCurrentUser(body.username);
    return body.username;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      setCurrentUser(null);
      return null;
    }
    throw error;
  }
}

export async function logout(): Promise<void> {
  try {
    await request("/api/auth/logout", { method: "POST" });
  } finally {
    setCurrentUser(null);
  }
}


export async function getBootstrap(): Promise<Bootstrap> {
  return request<Bootstrap>("/api/bootstrap");
}

export async function addRssSource(name: string, url: string): Promise<void> {
  await request("/api/sources", { method: "POST", body: JSON.stringify({ name, url, type: "rss" }) });
}

export type WebhookPlatform =
  | "webhook"
  | "feishu"
  | "slack"
  | "email"
  | "wecom"
  | "dingtalk"
  | "ruliu";

export async function addWebhookSource(
  name: string,
  secret?: string,
  platform: WebhookPlatform = "webhook",
): Promise<{ endpoint: string }> {
  return request<{ endpoint: string }>("/api/sources", {
    method: "POST",
    body: JSON.stringify({ name, type: platform, secret: secret?.trim() || undefined }),
  });
}

export async function addCalendarSource(name: string, url: string): Promise<void> {
  await request("/api/sources", { method: "POST", body: JSON.stringify({ name, url, type: "calendar" }) });
}

export async function createMonitor(name: string, intent: string, sourceIds: string[]): Promise<void> {
  await request("/api/monitors", { method: "POST", body: JSON.stringify({ name, intent, sourceIds }) });
}

export async function reorderBookmarks(ids: string[]): Promise<void> {
  await request("/api/bookmarks/reorder", { method: "POST", body: JSON.stringify({ ids }) });
}

export async function updateMonitor(
  id: string,
  patch: {
    enabled?: boolean;
    name?: string;
    intent?: string;
    sourceIds?: string[];
    volume?: VolumePolicy;
    maxSummaryChars?: number | null;
    tools?: string[];
    output?: { channel: "local" | "webhook"; notify: "always" | "approval"; webhookUrl?: string };
    group?: string;
  },
): Promise<void> {
  await request(`/api/monitors/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) });
}

export async function replaceMonitor(
  id: string,
  config: {
    name: string;
    enabled: boolean;
    sourceIds: string[];
    intent: string;
    volume: VolumePolicy;
    maxSummaryChars?: number | null;
    tools?: string[];
    output?: { channel: "local" | "webhook"; notify: "always" | "approval"; webhookUrl?: string };
    group?: string;
  },
): Promise<void> {
  await request(`/api/monitors/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(config) });
}

export async function deleteMonitor(id: string): Promise<void> {
  await request(`/api/monitors/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function cancelTask(id: string): Promise<void> {
  await request(`/api/tasks/${encodeURIComponent(id)}/cancel`, { method: "POST" });
}

export async function setBookmark(id: string, value: boolean): Promise<Task> {
  const body = await request<{ task: Task }>(`/api/tasks/${encodeURIComponent(id)}/bookmark`, {
    method: "POST",
    body: JSON.stringify({ value }),
  });
  return body.task;
}

export async function retryTask(id: string): Promise<void> {
  await request(`/api/tasks/${encodeURIComponent(id)}/retry`, { method: "POST" });
}

// ------------------------------------------------------- one-off and scheduled work

/** Queue one piece of work with its own instruction, without a Monitor. */
export async function createOneOffTask(input: { instruction: string; url?: string; title?: string }): Promise<Task> {
  const body = await request<{ ok: boolean; task: Task }>("/api/tasks", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return body.task;
}

export async function listSchedules(): Promise<Schedule[]> {
  const body = await request<{ schedules: Schedule[] }>("/api/schedules");
  return body.schedules;
}

export async function createSchedule(input: {
  instruction: string;
  timeOfDay: string;
  frequency: ScheduleFrequency;
  weekday?: number;
}): Promise<Schedule> {
  const body = await request<{ ok: boolean; schedule: Schedule }>("/api/schedules", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return body.schedule;
}

export async function setScheduleEnabled(id: string, enabled: boolean): Promise<Schedule> {
  const body = await request<{ ok: boolean; schedule: Schedule }>(`/api/schedules/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ enabled }),
  });
  return body.schedule;
}

export async function deleteSchedule(id: string): Promise<void> {
  await request(`/api/schedules/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** Global pause, quiet hours and the daily spend ceiling. */
export async function updateControls(patch: {
  paused?: boolean;
  quietStart?: string;
  quietEnd?: string;
  dailyCostCapUsd?: number;
}): Promise<void> {
  await request("/api/controls", { method: "POST", body: JSON.stringify(patch) });
}

export async function saveSettings(input: {
  apiKey?: string;
  clearKey?: boolean;
  provider?: string;
  model?: string;
  demoMode?: boolean;
}): Promise<void> {
  await request("/api/settings", { method: "POST", body: JSON.stringify(input) });
}

export async function getSystem(): Promise<SystemStatus> {
  const body = await request<{ system: SystemStatus }>("/api/system");
  return body.system;
}

export async function getOutbox(status?: string): Promise<{ outbox: OutboxMessage[]; stats: SystemStatus["outbox"] }> {
  const query = status ? `?status=${encodeURIComponent(status)}` : "";
  return request<{ outbox: OutboxMessage[]; stats: SystemStatus["outbox"] }>(`/api/outbox${query}`);
}

export async function approveOutboxMessage(id: string): Promise<void> {
  await request(`/api/outbox/${encodeURIComponent(id)}/approve`, { method: "POST" });
}

export async function rejectOutboxMessage(id: string): Promise<void> {
  await request(`/api/outbox/${encodeURIComponent(id)}/reject`, { method: "POST" });
}

export async function getEvents(
  params: { limit?: number; offset?: number; status?: string; sourceId?: string; monitorId?: string; q?: string } = {},
): Promise<{ events: EventRecord[]; total: number }> {
  const search = new URLSearchParams();
  if (params.limit !== undefined) search.set("limit", String(params.limit));
  if (params.offset !== undefined) search.set("offset", String(params.offset));
  if (params.status) search.set("status", params.status);
  if (params.sourceId) search.set("sourceId", params.sourceId);
  if (params.monitorId) search.set("monitorId", params.monitorId);
  if (params.q) search.set("q", params.q);
  const query = search.toString();
  return request<{ events: EventRecord[]; total: number }>(`/api/events${query ? `?${query}` : ""}`);
}

export async function routeEvents(eventIds: string[], monitorId: string): Promise<{ created: number; skipped: number }> {
  return request<{ created: number; skipped: number }>("/api/events/route", {
    method: "POST",
    body: JSON.stringify({ eventIds, monitorId }),
  });
}

export async function getMemory(): Promise<MemoryDoc> {
  const body = await request<{ memory: MemoryDoc }>("/api/memory");
  return body.memory;
}

export async function saveMemory(input: { raw: string }): Promise<void> {
  await request("/api/memory", { method: "PUT", body: JSON.stringify(input) });
}

export async function appendMemory(dimension: string, content: string): Promise<void> {
  await request("/api/memory/append", { method: "POST", body: JSON.stringify({ dimension, content }) });
}

export async function deleteMemoryEntry(dimension: string, line: number): Promise<void> {
  await request(`/api/memory/entry?dimension=${encodeURIComponent(dimension)}&line=${line}`, { method: "DELETE" });
}

export async function updateMemoryEntry(dimension: string, line: number, text: string): Promise<void> {
  await request("/api/memory/entry", { method: "PATCH", body: JSON.stringify({ dimension, line, text }) });
}

export async function getRuns(limit = 20): Promise<RunRecord[]> {
  const body = await request<{ runs: RunRecord[] }>(`/api/runs?limit=${limit}`);
  return body.runs;
}

export async function getRunTrace(id: string): Promise<unknown> {
  const body = await request<{ trace: unknown }>(`/api/runs/${encodeURIComponent(id)}/trace`);
  return body.trace;
}

export async function runBackup(): Promise<{ path: string; bytes: number }> {
  const body = await request<{ backup: { path: string; bytes: number } }>("/api/admin/backup", { method: "POST" });
  return body.backup;
}

export async function getToolCalls(limit = 50): Promise<ToolCallRecord[]> {
  const body = await request<{ toolCalls: ToolCallRecord[] }>(`/api/tool-calls?limit=${limit}`);
  return body.toolCalls;
}

export async function getDigest(date?: string): Promise<Digest> {
  const query = date ? `?date=${encodeURIComponent(date)}` : "";
  const body = await request<{ digest: Digest }>(`/api/digest${query}`);
  return body.digest;
}

export async function importMonitor(bundle: unknown): Promise<{ monitor: Monitor; sources: string[] }> {
  return request<{ monitor: Monitor; sources: string[] }>("/api/monitors/import", {
    method: "POST",
    body: JSON.stringify({ bundle }),
  });
}

export async function bulkAppendIntent(ids: string[], text: string): Promise<{ updated: string[]; skipped: string[]; missing: string[] }> {
  return request<{ updated: string[]; skipped: string[]; missing: string[] }>("/api/monitors/bulk-intent", {
    method: "POST",
    body: JSON.stringify({ ids, text }),
  });
}

export async function setMonitorsEnabled(ids: string[], enabled: boolean): Promise<{ updated: number; missing: string[] }> {
  return request<{ updated: number; missing: string[] }>("/api/monitors/bulk-enabled", {
    method: "POST",
    body: JSON.stringify({ ids, enabled }),
  });
}

export async function searchAll(query: string): Promise<SearchResults> {
  const body = await request<{ results: SearchResults }>(`/api/search?q=${encodeURIComponent(query)}`);
  return body.results;
}

export async function getSourceHealth(): Promise<SourceHealth[]> {
  const body = await request<{ sources: SourceHealth[] }>("/api/sources/health");
  return body.sources;
}

export async function getIntentHistory(monitorId: string): Promise<IntentHistoryEntry[]> {
  const body = await request<{ history: IntentHistoryEntry[] }>(`/api/monitors/${encodeURIComponent(monitorId)}/history`);
  return body.history;
}

export async function restoreIntent(monitorId: string, entryId: string): Promise<Monitor> {
  const body = await request<{ monitor: Monitor }>(
    `/api/monitors/${encodeURIComponent(monitorId)}/history/${encodeURIComponent(entryId)}/restore`,
    { method: "POST" },
  );
  return body.monitor;
}

export async function cloneMonitor(id: string): Promise<Monitor> {
  const body = await request<{ monitor: Monitor }>(`/api/monitors/${encodeURIComponent(id)}/clone`, { method: "POST" });
  return body.monitor;
}

export async function getTemplates(): Promise<MonitorTemplate[]> {
  const body = await request<{ templates: MonitorTemplate[] }>("/api/templates");
  return body.templates;
}

export async function applyTemplate(id: string): Promise<{ monitor: Monitor; sourceId: string }> {
  return request<{ monitor: Monitor; sourceId: string }>(`/api/templates/${encodeURIComponent(id)}/apply`, {
    method: "POST",
  });
}

export async function getWeekly(weeksAgo = 1): Promise<{
  markdown: string;
  start: string;
  end: string;
  done: number;
  cancelled: number;
  bookmarked: number;
  monitorCount: number;
  trend: string;
  sources: Array<{ label: string; done: number; cancelled: number }>;
  series: Array<{ start: string; end: string; label: string; done: number; cancelled: number }>;
}> {
  const body = await request<{
    report: {
      markdown: string;
      start: string;
      end: string;
      done: number;
      cancelled: number;
      bookmarked: number;
      monitorCount: number;
      trend: string;
      sources: Array<{ label: string; done: number; cancelled: number }>;
      series: Array<{ start: string; end: string; label: string; done: number; cancelled: number }>;
    };
  }>(`/api/weekly?weeks=${weeksAgo}`);
  return body.report;
}

export async function pushWeekly(): Promise<{ created: boolean; start: string; end: string; title: string }> {
  return request<{ created: boolean; start: string; end: string; title: string }>("/api/weekly/push", { method: "POST" });
}

export async function pushDigest(date?: string): Promise<{ created: boolean; date: string; title: string }> {
  return request<{ created: boolean; date: string; title: string }>("/api/digest/push", {
    method: "POST",
    body: JSON.stringify(date ? { date } : {}),
  });
}

export async function getExports(): Promise<{ dir: string; hour: number; files: ArchiveFile[] }> {
  return request<{ dir: string; hour: number; files: ArchiveFile[] }>("/api/exports");
}

export async function runExport(date?: string): Promise<{ path: string; bytes: number; count: number; date: string }> {
  const body = await request<{ result: { path: string; bytes: number; count: number; date: string } }>("/api/exports/run", {
    method: "POST",
    body: JSON.stringify(date ? { date } : {}),
  });
  return body.result;
}

export async function getRelatedTasks(taskId: string): Promise<RelatedTask[]> {
  const body = await request<{ related: RelatedTask[] }>(`/api/tasks/${encodeURIComponent(taskId)}/related`);
  return body.related;
}

export interface ChatToolEvent {
  id: string;
  name: string;
  phase: "start" | "end";
  input?: string;
  output?: string;
  isError?: boolean;
  durationMs?: number;
}

export interface ChatHandlers {
  onDelta(text: string): void;
  onThinking(text: string): void;
  onTool(event: ChatToolEvent): void;
  onDone(): void;
  onError(message: string): void;
}

export async function streamChat(message: string, handlers: ChatHandlers, sessionId?: string): Promise<void> {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", ...userHeaders() },
    body: JSON.stringify({ message, sessionId }),
  });
  if (!response.ok || !response.body) {
    handlers.onError((await response.text()) || `HTTP ${response.status}`);
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index = buffer.indexOf("\n\n");
    while (index >= 0) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const dataLine = block
        .split("\n")
        .find((line) => line.startsWith("data: "));
      if (dataLine) {
        try {
          const event = JSON.parse(dataLine.slice(6));
          if (event.type === "delta") handlers.onDelta(String(event.text ?? ""));
          else if (event.type === "thinking_delta") handlers.onThinking(String(event.text ?? ""));
          else if (event.type === "tool") {
            handlers.onTool({
              id: String(event.id ?? event.name ?? "tool"),
              name: String(event.name ?? "tool"),
              phase: event.phase === "end" ? "end" : "start",
              input: typeof event.input === "string" ? event.input : undefined,
              output: typeof event.output === "string" ? event.output : undefined,
              isError: Boolean(event.isError),
              durationMs: typeof event.durationMs === "number" ? event.durationMs : undefined,
            });
          } else if (event.type === "done") handlers.onDone();
          else if (event.type === "error") handlers.onError(String(event.message ?? "unknown error"));
        } catch {
          // ignore malformed SSE frame
        }
      }
      index = buffer.indexOf("\n\n");
    }
  }
}


export async function createChatSession(title = "新对话"): Promise<ChatSession> {
  const body = await request<{ session: ChatSession }>("/api/chat/sessions", {
    method: "POST",
    body: JSON.stringify({ title }),
  });
  return body.session;
}

export async function getChatMessages(sessionId: string): Promise<ChatMessage[]> {
  const body = await request<{ messages: ChatMessage[] }>(
    `/api/chat/sessions/${encodeURIComponent(sessionId)}/messages`,
  );
  return body.messages;
}

export async function pinChatSession(sessionId: string, pinned: boolean): Promise<void> {
  await request(`/api/chat/sessions/${encodeURIComponent(sessionId)}`, {
    method: "PATCH",
    body: JSON.stringify({ pinned }),
  });
}

export async function renameChatSession(sessionId: string, title: string): Promise<void> {
  await request(`/api/chat/sessions/${encodeURIComponent(sessionId)}`, {
    method: "PATCH",
    body: JSON.stringify({ title }),
  });
}

export async function deleteChatSession(sessionId: string): Promise<void> {
  await request(`/api/chat/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
}
