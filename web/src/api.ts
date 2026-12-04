import { parseContentDispositionFilename } from "./download-filename";
import type {
  AccountRecord,
  ArchiveFile,
  Bootstrap,
  ChatMessage,
  ChatSession,
  Digest,
  EventRecord,
  EvolutionApprovalResult,
  EvolutionMergeResult,
  EvolutionProposal,
  EvolutionSnapshot,
  EvolutionStatus,
  FeishuChatSummary,
  FeishuStatus,
  IntentHistoryEntry,
  MemoryDoc,
  Monitor,
  MonitorTemplate,
  OutboxMessage,
  OwnerProfile,
  PluginPatch,
  PluginSourceResult,
  PluginTestResult,
  PluginView,
  ProfileProbeAction,
  ProfileProbeAnswerResult,
  ProfileProbeDimension,
  ProfileProbeOption,
  ProfileProbeQuestion,
  ProfileProbeStatus,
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
  WeeklyReport,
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
export async function downloadFile(url: string, fallbackName = "heron-export.txt"): Promise<void> {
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
  const name = parseContentDispositionFilename(disposition, fallbackName);
  // In the desktop shell, hand the bytes to the main process: Chromium's blob
  // download path is unreliable for sandboxed renderers, while a direct write is
  // deterministic and can show a native "saved to …" notification.
  if (window.heronDesktop?.saveDownload) {
    await window.heronDesktop.saveDownload(name, await blob.arrayBuffer());
    return;
  }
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

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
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
    output?: { channel: "local" | "webhook" | "feishu"; notify: "always" | "approval"; webhookUrl?: string; chatId?: string };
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
    output?: { channel: "local" | "webhook" | "feishu"; notify: "always" | "approval"; webhookUrl?: string; chatId?: string };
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
}): Promise<void> {
  await request("/api/settings", { method: "POST", body: JSON.stringify(input) });
}

export async function getSystem(): Promise<SystemStatus> {
  const body = await request<{ system: SystemStatus }>("/api/system");
  return body.system;
}

// ------------------------------------------------------------------ plugins

/** The plugin catalog with the current user's enable/config/permission state. */
export async function getPlugins(): Promise<PluginView[]> {
  const body = await request<{ ok: boolean; plugins: PluginView[] }>("/api/plugins");
  return body.plugins;
}

export async function updatePlugin(id: string, patch: PluginPatch): Promise<PluginView> {
  const body = await request<{ ok: boolean; plugin: PluginView }>(`/api/plugins/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  return body.plugin;
}

export async function testPlugin(id: string): Promise<PluginTestResult> {
  const body = await request<{ ok: boolean; result: PluginTestResult }>(
    `/api/plugins/${encodeURIComponent(id)}/test`,
    { method: "POST" },
  );
  return body.result;
}

/** Add one source instance of a plugin (RSS, calendar, Feishu events, …). */
export async function addPluginSource(id: string, input: Record<string, unknown>): Promise<PluginSourceResult> {
  const body = await request<{ ok: boolean; source: PluginSourceResult["source"]; endpoint?: string }>(
    `/api/plugins/${encodeURIComponent(id)}/sources`,
    { method: "POST", body: JSON.stringify(input) },
  );
  return { source: body.source, endpoint: body.endpoint };
}

// -------------------------------------------------------------- profile probe

const DEFAULT_PROFILE_PROBE: ProfileProbeStatus = {
  enabled: true,
  everyK: 5,
  askable: true,
  noticeSeen: false,
  answered: 0,
  skipped: 0,
  dismissed: 0,
};

/**
 * Probe state is part of bootstrap too; the dedicated endpoint keeps the
 * settings screen cheap to refresh. Older servers only expose bootstrap, so a
 * 404 falls back to it instead of breaking the settings block.
 */
export async function getProfileProbeConfig(): Promise<ProfileProbeStatus> {
  try {
    const body = await request<{ ok: boolean; profileProbe: ProfileProbeStatus }>("/api/profile-probe");
    return body.profileProbe;
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
    const bootstrap = await getBootstrap();
    return bootstrap.settings.profileProbe ?? DEFAULT_PROFILE_PROBE;
  }
}

export async function updateProfileProbeConfig(patch: {
  enabled?: boolean;
  everyK?: number;
}): Promise<ProfileProbeStatus> {
  const body = await request<{ ok: boolean; profileProbe: ProfileProbeStatus }>("/api/profile-probe/config", {
    method: "POST",
    body: JSON.stringify(patch),
  });
  return body.profileProbe;
}

/** Answer, skip or dismiss one in-chat profile question. */
export async function answerProfileProbe(input: {
  questionId: string;
  sessionId?: string;
  action: ProfileProbeAction;
  answerId?: string;
}): Promise<ProfileProbeAnswerResult> {
  const body = await request<{
    ok: boolean;
    profileProbe: ProfileProbeStatus;
    entry?: { dimension: string; text: string };
  }>("/api/profile-probe/answer", { method: "POST", body: JSON.stringify(input) });
  return { profileProbe: body.profileProbe, entry: body.entry };
}

// ---------------------------------------------------------------- evolution

export async function getEvolution(): Promise<EvolutionSnapshot> {
  const body = await request<{ ok: boolean; status: EvolutionStatus; proposals: EvolutionProposal[] }>(
    "/api/evolution",
  );
  return { status: body.status, proposals: body.proposals };
}

export async function runEvolution(): Promise<EvolutionStatus> {
  const body = await request<{ ok: boolean; status: EvolutionStatus }>("/api/evolution/run", { method: "POST" });
  return body.status;
}

export async function approveEvolutionProposal(id: string): Promise<EvolutionApprovalResult> {
  const body = await request<{
    ok: boolean;
    proposal: EvolutionProposal;
    applied: boolean;
    conflicts?: string[];
  }>(`/api/evolution/proposals/${encodeURIComponent(id)}/approve`, { method: "POST" });
  return { proposal: body.proposal, applied: body.applied, conflicts: body.conflicts };
}

export async function rejectEvolutionProposal(id: string): Promise<EvolutionProposal> {
  const body = await request<{ ok: boolean; proposal: EvolutionProposal }>(
    `/api/evolution/proposals/${encodeURIComponent(id)}/reject`,
    { method: "POST" },
  );
  return body.proposal;
}

export async function mergeEvolutionProposals(ids: string[]): Promise<EvolutionMergeResult> {
  const body = await request<{
    ok: boolean;
    applied: string[];
    conflicts: Array<{ id: string; conflicts: string[] }>;
  }>("/api/evolution/merge", { method: "POST", body: JSON.stringify({ ids }) });
  return { applied: body.applied, conflicts: body.conflicts ?? [] };
}

// -------------------------------------------------------------------- feishu

export interface FeishuConfigPatch {
  appId?: string;
  appSecret?: string;
  defaultChatId?: string;
  watchEnabled?: boolean;
  includeSelf?: boolean;
  pollMs?: number;
  watchChats?: string[];
  mode?: "auto" | "ws" | "poll";
}

export interface FeishuTestResult {
  ok: boolean;
  bot?: string;
  chats?: number;
  error?: string;
  status: FeishuStatus;
}

export async function saveFeishuConfig(patch: FeishuConfigPatch): Promise<FeishuStatus> {  const body = await request<{ status: FeishuStatus }>("/api/feishu/config", {
    method: "POST",
    body: JSON.stringify(patch),
  });
  return body.status;
}

export async function testFeishu(): Promise<FeishuTestResult> {
  return request<FeishuTestResult>("/api/feishu/test", { method: "POST" });
}

export interface FeishuDiagnosis {
  ok: boolean;
  bot?: string;
  chats: number;
  canReadMessages: boolean;
  error?: string;
  hint?: string;
}

export async function diagnoseFeishu(): Promise<FeishuDiagnosis> {
  const body = await request<{ diagnosis: FeishuDiagnosis }>("/api/feishu/diagnose", { method: "POST" });
  return body.diagnosis;
}

export async function getFeishuChats(): Promise<FeishuChatSummary[]> {
  const body = await request<{ chats: FeishuChatSummary[] }>("/api/feishu/chats");
  return body.chats;
}

export async function pollFeishu(): Promise<{ chats: number; newMessages: number; status: FeishuStatus }> {
  return request("/api/feishu/poll", { method: "POST" });
}

// --------------------------------------------------------------------- owner

export interface OwnerPatch {
  name?: string;
  feishuOpenId?: string;
  displayName?: string;
  aliases?: string[];
  timezone?: string;
}

export async function saveOwner(patch: OwnerPatch): Promise<OwnerProfile> {
  const body = await request<{ owner: OwnerProfile }>("/api/owner", {
    method: "POST",
    body: JSON.stringify(patch),
  });
  return body.owner;
}

export interface OnboardingAnswers {
  name?: string;
  timezone?: string;
  identity?: string;
  goals?: string;
  interests?: string;
  output?: string;
  boundaries?: string;
  skip?: boolean;
  watch?: { kind: "arxiv" | "rss"; target: string; intent?: string };
}

export async function saveOnboarding(answers: OnboardingAnswers): Promise<OwnerProfile> {
  const body = await request<{ owner: OwnerProfile }>("/api/onboarding", {
    method: "POST",
    body: JSON.stringify(answers),
  });
  return body.owner;
}

export interface OnboardingQuestion {
  key: string;
  prompt: string;
  optional?: boolean;
}

export interface OnboardingView {
  active: boolean;
  done: boolean;
  index: number;
  total: number;
  question?: OnboardingQuestion;
  history: Array<{ role: "agent" | "user"; text: string }>;
}

export async function getOnboarding(): Promise<OnboardingView> {
  const body = await request<{ onboarding: OnboardingView }>("/api/onboarding");
  return body.onboarding;
}

export async function answerOnboarding(text: string): Promise<OnboardingView & { finished: boolean; summary?: string }> {
  const body = await request<{ onboarding: OnboardingView & { finished: boolean; summary?: string } }>(
    "/api/onboarding/answer",
    { method: "POST", body: JSON.stringify({ text }) },
  );
  return body.onboarding;
}

export async function skipOnboarding(): Promise<void> {
  await request("/api/onboarding/skip", { method: "POST" });
}

export async function unbindOwnerIdentity(kind: "feishu" | "email" | "wecom" | "slack", id?: string): Promise<OwnerProfile> {
  const query = new URLSearchParams({ kind, ...(id ? { id } : {}) });
  const body = await request<{ owner: OwnerProfile }>(`/api/owner/binding?${query.toString()}`, { method: "DELETE" });
  return body.owner;
}

export interface PendingVerification {
  code: string;
  createdAt: string;
  expiresAt: string;
}

export async function startFeishuVerification(): Promise<PendingVerification> {
  const body = await request<{ pending: PendingVerification }>("/api/owner/verify", { method: "POST" });
  return body.pending;
}

export async function cancelFeishuVerification(): Promise<void> {
  await request("/api/owner/verify", { method: "DELETE" });
}

export interface IdentityCard {
  version: 1;
  exportedAt: string;
  account: AccountRecord;
  owner: OwnerProfile;
  profile: string;
}

export async function exportIdentity(): Promise<IdentityCard> {
  const body = await request<{ card: IdentityCard }>("/api/identity/export");
  return body.card;
}

export async function importIdentity(card: unknown, includeProfile: boolean): Promise<OwnerProfile> {
  const body = await request<{ owner: OwnerProfile }>("/api/identity/import", {
    method: "POST",
    body: JSON.stringify({ card, includeProfile }),
  });
  return body.owner;
}

export async function getOutbox(
  status?: string,
  limit?: number,
): Promise<{ outbox: OutboxMessage[]; stats: SystemStatus["outbox"] }> {
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (limit !== undefined) params.set("limit", String(limit));
  const query = params.toString();
  return request<{ outbox: OutboxMessage[]; stats: SystemStatus["outbox"] }>(`/api/outbox${query ? `?${query}` : ""}`);
}

export async function approveOutboxMessage(id: string): Promise<void> {
  await request(`/api/outbox/${encodeURIComponent(id)}/approve`, { method: "POST" });
}

export async function rejectOutboxMessage(id: string): Promise<void> {
  await request(`/api/outbox/${encodeURIComponent(id)}/reject`, { method: "POST" });
}

export async function approveAllOutboxMessages(): Promise<{ count: number; stats: SystemStatus["outbox"] }> {
  return request<{ ok: boolean; count: number; stats: SystemStatus["outbox"] }>("/api/outbox/approve-all", {
    method: "POST",
  });
}

export async function rejectAllOutboxMessages(): Promise<{ count: number; stats: SystemStatus["outbox"] }> {
  return request<{ ok: boolean; count: number; stats: SystemStatus["outbox"] }>("/api/outbox/reject-all", {
    method: "POST",
  });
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

export interface MemoryRevision {
  name: string;
  at: string;
  bytes: number;
}

export async function listMemoryRevisions(): Promise<MemoryRevision[]> {
  const body = await request<{ revisions: MemoryRevision[] }>("/api/memory/revisions");
  return body.revisions;
}

export async function restoreMemoryRevision(name: string): Promise<void> {
  await request(`/api/memory/revisions/${encodeURIComponent(name)}/restore`, { method: "POST" });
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

export async function getDigest(date?: string, monitorId?: string): Promise<Digest> {
  const params = new URLSearchParams();
  if (date) params.set("date", date);
  if (monitorId) params.set("monitorId", monitorId);
  const query = params.toString();
  const body = await request<{ digest: Digest }>(`/api/digest${query ? `?${query}` : ""}`);
  return body.digest;
}

export async function getWeeklyReport(weeksAgo = 0, monitorId?: string): Promise<WeeklyReport> {
  const params = new URLSearchParams({ weeks: String(weeksAgo) });
  if (monitorId) params.set("monitorId", monitorId);
  const body = await request<{ report: WeeklyReport }>(`/api/weekly?${params.toString()}`);
  return body.report;
}

export async function getMemoryJournal(date?: string): Promise<{
  date: string;
  content: string;
  dates: Array<{ date: string; bytes: number }>;
}> {
  const query = date ? `?date=${encodeURIComponent(date)}` : "";
  return request(`/api/memory/journal${query}`);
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
  onSession?(sessionId: string): void;
  onDelta(text: string): void;
  onThinking(text: string): void;
  onTool(event: ChatToolEvent): void;
  /** Final SSE event of a turn: one periodic profile question. */
  onProbe?(question: ProfileProbeQuestion): void;
  onDone(): void;
  onError(message: string): void;
}

const PROFILE_PROBE_DIMENSIONS = new Set<ProfileProbeDimension>([
  "identity",
  "goals",
  "interests",
  "output",
  "boundaries",
]);

/** SSE payloads are untrusted JSON; keep only the fields the probe card uses. */
function readProbeQuestion(value: unknown): ProfileProbeQuestion | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || typeof record.prompt !== "string") return undefined;
  if (typeof record.dimension !== "string" || !PROFILE_PROBE_DIMENSIONS.has(record.dimension as ProfileProbeDimension)) {
    return undefined;
  }
  const options: ProfileProbeOption[] = [];
  if (Array.isArray(record.options)) {
    for (const item of record.options) {
      if (!item || typeof item !== "object") continue;
      const option = item as Record<string, unknown>;
      if (typeof option.id === "string" && typeof option.label === "string") {
        options.push({ id: option.id, label: option.label });
      }
    }
  }
  if (!options.length) return undefined;
  return {
    id: record.id,
    prompt: record.prompt,
    options,
    dimension: record.dimension as ProfileProbeDimension,
    notice: record.notice === true ? true : undefined,
    askedAt: typeof record.askedAt === "string" ? record.askedAt : new Date().toISOString(),
  };
}

export async function streamChat(message: string, handlers: ChatHandlers, sessionId?: string, workbenchId?: string): Promise<void> {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", ...userHeaders() },
    body: JSON.stringify({ message, sessionId, ...(workbenchId ? { workbenchId } : {}) }),
  });
  if (!response.ok || !response.body) {
    const raw = await response.text().catch(() => "");
    let errText = raw;
    try {
      const parsed = JSON.parse(raw) as { error?: unknown };
      if (typeof parsed?.error === "string" && parsed.error.trim()) errText = parsed.error.trim();
    } catch {
      // keep raw text fallback
    }
    handlers.onError(errText || `HTTP ${response.status}`);
    return;
  }

  const processBlock = (block: string) => {
    const dataLine = block
      .split("\n")
      .find((line) => line.startsWith("data: "));
    if (!dataLine) return;
    try {
      const event = JSON.parse(dataLine.slice(6));
      if (event.type === "user" && typeof event.sessionId === "string" && event.sessionId) {
        handlers.onSession?.(event.sessionId);
      } else if (event.type === "delta") handlers.onDelta(String(event.text ?? ""));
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
      else if (event.type === "probe") {
        const question = readProbeQuestion(event.question);
        if (question) handlers.onProbe?.(question);
      } else if (event.type === "error") handlers.onError(String(event.message ?? "unknown error"));
    } catch {
      // ignore malformed SSE frame
    }
  };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let index = buffer.indexOf("\n\n");
      while (index >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        processBlock(block);
        index = buffer.indexOf("\n\n");
      }
    }
    buffer += decoder.decode().replace(/\r\n/g, "\n");
    if (buffer.trim()) {
      for (const tail of buffer.split("\n\n")) {
        if (tail.trim()) processBlock(tail);
      }
    }
  } finally {
    reader.releaseLock();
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

// ----------------------------------------------------------------- memory RSI

export interface MemoryRsiWeights {
  exact: number;
  bm25: number;
  semantic: number;
  recency: number;
  salience: number;
  reinforcement: number;
}

export interface MemoryRsiStats {
  total: number;
  byLayer: { episodic: number; semantic: number; core: number };
  byStatus: { active: number; superseded: number; archived: number };
  retrievals: number;
  feedback: { helpful: number; irrelevant: number; outdated: number; contradicted: number };
  weights: MemoryRsiWeights;
}

export interface MemoryRsiItem {
  id: string;
  layer: "episodic" | "semantic" | "core";
  dimension: string;
  status: "active" | "superseded" | "archived";
  content: string;
  entityKeys: string[];
  tags: string[];
  originChatSessionId?: string;
  monitorId?: string;
  taskId?: string;
  scheduleId?: string;
  eventId?: string;
  provenanceTags?: string[];
  confidence: number;
  salience: number;
  evidenceCount: number;
  accessCount: number;
  updatedAt: string;
}

export interface RecalledMemoryHit {
  item: MemoryRsiItem;
  score: number;
  matchKind: string;
}

export async function getMemoryRsi(
  layer?: MemoryRsiItem["layer"],
  status?: MemoryRsiItem["status"],
): Promise<{ stats: MemoryRsiStats; items: MemoryRsiItem[] }> {
  const params = new URLSearchParams();
  if (layer) params.set("layer", layer);
  if (status) params.set("status", status);
  const qs = params.toString();
  const body = await request<{ ok: boolean; stats: MemoryRsiStats; items: MemoryRsiItem[] }>(
    `/api/memory/rsi${qs ? `?${qs}` : ""}`,
  );
  return { stats: body.stats, items: body.items };
}

export async function recallMemoryRsi(query: string, limit = 6): Promise<{ retrievalId: string; results: RecalledMemoryHit[]; latencyMs: number }> {
  const body = await request<{ ok: boolean; retrievalId: string; results: RecalledMemoryHit[]; latencyMs: number }>(
    "/api/memory/rsi/recall",
    { method: "POST", body: JSON.stringify({ query, limit }) },
  );
  return { retrievalId: body.retrievalId, results: body.results, latencyMs: body.latencyMs };
}

export async function sendMemoryRsiFeedback(
  memoryId: string,
  signal: "helpful" | "irrelevant" | "outdated" | "contradicted",
  matchedVia?: string,
): Promise<{ stats: MemoryRsiStats }> {
  const body = await request<{ ok: boolean; stats: MemoryRsiStats }>("/api/memory/rsi/feedback", {
    method: "POST",
    body: JSON.stringify({ memoryId, signal, matchedVia }),
  });
  return { stats: body.stats };
}

export async function consolidateMemoryRsiApi(syncToProfile = false): Promise<{
  stats: MemoryRsiStats;
  result: { promotedToSemantic: string[]; promotedToProfile: string[]; archivedIds: string[] };
}> {
  const body = await request<{
    ok: boolean;
    stats: MemoryRsiStats;
    result: { promotedToSemantic: string[]; promotedToProfile: string[]; archivedIds: string[] };
  }>("/api/memory/rsi/consolidate", {
    method: "POST",
    body: JSON.stringify({ syncToProfile }),
  });
  return { stats: body.stats, result: body.result };
}
