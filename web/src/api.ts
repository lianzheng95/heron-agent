import { parseContentDispositionFilename } from "./download-filename";
import type {
  AccountRecord,
  ActivityEntry,
  ActivityKind,
  AgentPlaybook,
  PetAction,
  PetState,
  ArchiveFile,
  AutomationItem,
  Bootstrap,
  ChatEntityRef,
  ChatMessage,
  ChatSession,
  CustomProviderConfig,
  CustomSkill,
  Digest,
  EventRecord,
  EvolutionApprovalResult,
  EvolutionBuildStatus,
  EvolutionCommitRecord,
  EvolutionMergeResult,
  EvolutionProposal,
  EvolutionSnapshot,
  EvolutionStatus,
  FeishuChatSummary,
  FeishuStatus,
  IntentHistoryEntry,
  InternalEvolutionProposal,
  MemoryDoc,
  Monitor,
  MonitorOutput,
  MonitorTemplate,
  OutboxMessage,
  OwnerProfile,
  PersonalEvolutionSnapshot,
  PersonalTelemetrySummary,
  PluginPatch,
  PluginSourceResult,
  PluginTestResult,
  PluginView,
  ShoppingPlatform,
  ShoppingSessionsMap,
  ProfileProbeAction,
  ProfileProbeAnswerResult,
  ProfileProbeDimension,
  ProfileProbeOption,
  ProfileProbeQuestion,
  ProfileProbeStatus,
  RadarPaperItem,
  RelatedTask,
  RunRecord,
  Schedule,
  ScheduleFrequency,
  SearchResults,
  Source,
  SourceHealth,
  SystemStatus,
  Task,
  TaskStatus,
  ToolCallRecord,
  UpdateSnapshot,
  UserProfileSummary,
  VolumePolicy,
  WeeklyReport,
  WorkspacesResponse,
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
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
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
    let code: string | undefined;
    try {
      const parsed = JSON.parse(body) as { error?: unknown; code?: unknown };
      if (typeof parsed?.error === "string") message = parsed.error;
      if (typeof parsed?.code === "string") code = parsed.code;
    } catch {
      // not JSON; keep the raw body
    }
    throw new ApiError(message || `HTTP ${response.status}`, response.status, code);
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

function normalizeProfiles(raw: unknown): UserProfileSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) =>
    typeof item === "string"
      ? { username: item, createdAt: "", lastActiveAt: "" }
      : {
          username: String((item as Record<string, unknown>)?.username ?? ""),
          createdAt: String((item as Record<string, unknown>)?.createdAt ?? ""),
          lastActiveAt: String((item as Record<string, unknown>)?.lastActiveAt ?? ""),
        },
  );
}

export interface AuthProfiles {
  current: string | null;
  primary: string | null;
  needsRegistration: boolean;
  profiles: UserProfileSummary[];
  workspaceRoot: string;
  userDir: string | null;
  defaultWorkspace: string;
}

function normalizeAuthProfiles(res: Record<string, unknown>): AuthProfiles {
  return {
    current: (res.current as string | null) ?? null,
    primary: (res.primary as string | null) ?? null,
    needsRegistration: Boolean(res.needsRegistration),
    profiles: normalizeProfiles(res.profiles),
    workspaceRoot: String(res.workspaceRoot ?? ""),
    userDir: (res.userDir as string | null) ?? null,
    defaultWorkspace: String(res.defaultWorkspace ?? ""),
  };
}

export async function getAuthProfiles(): Promise<AuthProfiles> {
  return normalizeAuthProfiles(await request<Record<string, unknown>>("/api/auth/profiles"));
}

/** Register a brand-new user (first launch or 「新建用户」) and make it current. */
export async function registerUser(username: string): Promise<AuthProfiles & { username: string }> {
  const body = await request<Record<string, unknown>>("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ username }),
  });
  setCurrentUser(String(body.username));
  return { ...normalizeAuthProfiles(body), username: String(body.username) };
}

/** Delete a user: the whole user folder is moved to `workspace/.trash/`. */
export async function deleteUser(username: string): Promise<AuthProfiles & { trashPath: string }> {
  const body = await request<Record<string, unknown>>(`/api/auth/profiles/${encodeURIComponent(username)}`, {
    method: "DELETE",
  });
  return { ...normalizeAuthProfiles(body), trashPath: String(body.trashPath ?? "") };
}

export async function switchAuthProfile(username: string): Promise<AuthProfiles & { username: string; created: boolean }> {
  const body = await request<Record<string, unknown>>("/api/auth/switch", {
    method: "POST",
    body: JSON.stringify({ username }),
  });
  setCurrentUser(String(body.username));
  return { ...normalizeAuthProfiles(body), username: String(body.username), created: Boolean(body.created) };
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

/** Reveal the full token-bearing webhook URL for one push source (owner-only UI). */
export async function revealWebhookEndpoint(sourceId: string): Promise<string> {
  const body = await request<{ endpoint: string }>(
    `/api/sources/${encodeURIComponent(sourceId)}/webhook-endpoint`,
    { method: "POST" },
  );
  return body.endpoint;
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
    output?: MonitorOutput;
    group?: string;
    workspaceDir?: string;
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
    output?: MonitorOutput;
    group?: string;
    workspaceDir?: string;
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

export async function setChatMessageBookmark(id: string, bookmarked: boolean): Promise<ChatMessage> {
  const body = await request<{ message: ChatMessage }>(`/api/chat/messages/${encodeURIComponent(id)}/bookmark`, {
    method: "POST",
    body: JSON.stringify({ bookmarked }),
  });
  return body.message;
}

export async function getBookmarks(): Promise<{
  messages: Array<ChatMessage & { sessionTitle: string }>;
  tasks: Task[];
}> {
  return request("/api/bookmarks");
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
  activeConnectionId?: string;
  demoMode?: boolean;
  backgroundConnectionId?: string;
  backgroundProvider?: string;
  backgroundModel?: string;
  ollamaBaseUrl?: string;
  customProviders?: CustomProviderConfig[];
  defaultWorkspace?: string;
  briefingDailyEnabled?: boolean;
  briefingDailyTime?: string;
  briefingWeeklyEnabled?: boolean;
  briefingWeeklyDay?: number;
  briefingWeeklyTime?: string;
}): Promise<void> {
  await request("/api/settings", { method: "POST", body: JSON.stringify(input) });
}

// ------------------------------------------------------------- API connections

export async function saveApiConnection(input: {
  id?: string;
  name?: string;
  provider: string;
  model?: string;
  apiKey?: string;
  clearKey?: boolean;
  makeActive?: boolean;
}): Promise<void> {
  await request("/api/settings/connections", { method: "POST", body: JSON.stringify(input) });
}

export async function activateApiConnection(id: string): Promise<void> {
  await request(`/api/settings/connections/${encodeURIComponent(id)}/activate`, { method: "POST" });
}

export async function deleteApiConnection(id: string): Promise<void> {
  await request(`/api/settings/connections/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function uploadWorkspaceFile(input: {
  filename: string;
  base64: string;
  workspaceDir?: string;
  saveAsResume?: boolean;
}): Promise<{
  ok: boolean;
  filename: string;
  relativePath: string;
  bytes: number;
  workspaceDir: string;
  resumeParsed?: boolean;
  resumeHeadline?: string;
}> {
  return request("/api/workspaces/upload", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function getSystem(): Promise<SystemStatus> {
  const body = await request<{ system: SystemStatus }>("/api/system");
  return body.system;
}

// ------------------------------------------------------------------ updates

export async function getUpdateSnapshot(): Promise<UpdateSnapshot> {
  const body = await request<{ ok: boolean; update: UpdateSnapshot }>("/api/updates");
  return body.update;
}

export async function checkForUpdates(): Promise<UpdateSnapshot> {
  const body = await request<{ ok: boolean; update: UpdateSnapshot }>("/api/updates/check", { method: "POST" });
  return body.update;
}

export async function backupBeforeUpdate(): Promise<{
  ok: boolean;
  backups: Array<{ username: string; path: string; bytes: number }>;
  failures: Array<{ username: string; error: string }>;
}> {
  return request("/api/updates/backup", { method: "POST" });
}

/** What installing right now would interrupt (tasks pause and resume after restart). */
export async function getUpdatePreflight(): Promise<{ running: number; queued: number; users: number }> {
  return request("/api/updates/preflight");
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

export interface ShoppingLoginResponse {
  ok: boolean;
  connected: boolean;
  status: "connected" | "timeout" | "closed_without_login" | "browser_unavailable" | "error";
  accountHint?: string;
  message: string;
  sessions: ShoppingSessionsMap;
}

export async function getShoppingSessions(): Promise<ShoppingSessionsMap> {
  const body = await request<{ ok: boolean; sessions: ShoppingSessionsMap }>("/api/shopping/sessions");
  return body.sessions;
}

export async function loginShoppingSession(
  platform: ShoppingPlatform,
  waitForLoginMs = 120_000,
  targetUrl?: string,
): Promise<ShoppingLoginResponse> {
  return request<ShoppingLoginResponse>(`/api/shopping/sessions/${encodeURIComponent(platform)}/login`, {
    method: "POST",
    body: JSON.stringify({ waitForLoginMs, ...(targetUrl ? { targetUrl } : {}) }),
  });
}

export async function logoutShoppingSession(platform: ShoppingPlatform): Promise<ShoppingSessionsMap> {
  const body = await request<{ ok: boolean; sessions: ShoppingSessionsMap }>(
    `/api/shopping/sessions/${encodeURIComponent(platform)}`,
    { method: "DELETE" },
  );
  return body.sessions;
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
  const body = await request<{
    ok: boolean;
    status: EvolutionStatus;
    proposals: EvolutionProposal[];
    radar?: RadarPaperItem[];
    commits?: EvolutionCommitRecord[];
    build?: EvolutionBuildStatus;
  }>("/api/evolution");
  return {
    status: body.status,
    proposals: body.proposals,
    radar: body.radar ?? [],
    commits: body.commits ?? [],
    build: body.build,
  };
}

export async function runEvolution(): Promise<EvolutionStatus> {
  const body = await request<{ ok: boolean; status: EvolutionStatus }>("/api/evolution/run", { method: "POST" });
  return body.status;
}

export async function refreshEvolutionRadar(): Promise<RadarPaperItem[]> {
  const body = await request<{ ok: boolean; radar: RadarPaperItem[] }>("/api/evolution/radar", { method: "POST" });
  return body.radar ?? [];
}

export async function bindEvolutionRepo(repoPath: string): Promise<{ repo: string; status: EvolutionStatus }> {
  return request("/api/evolution/repo", {
    method: "POST",
    body: JSON.stringify({ repoPath }),
  });
}

export async function approveEvolutionProposal(id: string): Promise<EvolutionApprovalResult> {
  const body = await request<{
    ok: boolean;
    proposal: EvolutionProposal;
    applied: boolean;
    commitSha?: string;
    conflicts?: string[];
  }>(`/api/evolution/proposals/${encodeURIComponent(id)}/approve`, { method: "POST" });
  return { proposal: body.proposal, applied: body.applied, commitSha: body.commitSha, conflicts: body.conflicts };
}

export async function rebaseEvolutionProposal(id: string): Promise<{
  proposal: EvolutionProposal;
  rebased: boolean;
  error?: string;
}> {
  return request(`/api/evolution/proposals/${encodeURIComponent(id)}/rebase`, { method: "POST" });
}

export async function rollbackEvolutionCommit(id: string): Promise<{
  reverted: boolean;
  commit?: EvolutionCommitRecord;
  error?: string;
}> {
  return request(`/api/evolution/commits/${encodeURIComponent(id)}/rollback`, { method: "POST" });
}

export async function startEvolutionBuild(mode: "web" | "desktop"): Promise<EvolutionBuildStatus> {
  const body = await request<{ ok: boolean; build: EvolutionBuildStatus }>("/api/evolution/build", {
    method: "POST",
    body: JSON.stringify({ mode }),
  });
  return body.build;
}

export async function getEvolutionBuildStatus(): Promise<EvolutionBuildStatus> {
  const body = await request<{ ok: boolean; build: EvolutionBuildStatus }>("/api/evolution/build");
  return body.build;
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

export async function getAutomationHistory(id: string): Promise<IntentHistoryEntry[]> {
  const body = await request<{ history: IntentHistoryEntry[] }>(
    `/api/automations/${encodeURIComponent(id)}/history`,
  );
  return body.history;
}

export async function restoreAutomationHistory(
  id: string,
  entryId: string,
): Promise<{ monitor?: Monitor; schedule?: Schedule }> {
  const body = await request<{ monitor?: Monitor; schedule?: Schedule }>(
    `/api/automations/${encodeURIComponent(id)}/history/${encodeURIComponent(entryId)}/restore`,
    { method: "POST" },
  );
  return body;
}

export async function cloneMonitor(id: string): Promise<Monitor> {
  const body = await request<{ monitor: Monitor }>(`/api/monitors/${encodeURIComponent(id)}/clone`, { method: "POST" });
  return body.monitor;
}

export async function getTemplates(): Promise<MonitorTemplate[]> {
  const body = await request<{ templates: MonitorTemplate[] }>("/api/templates");
  return body.templates;
}

export async function applyTemplate(id: string, workbenchId?: string): Promise<{ monitor: Monitor; sourceId: string }> {
  return request<{ monitor: Monitor; sourceId: string }>(`/api/templates/${encodeURIComponent(id)}/apply`, {
    method: "POST",
    ...(workbenchId === undefined ? {} : { body: JSON.stringify({ workbenchId }) }),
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
  /** Server replaced the streamed text (e.g. blocked a system-prompt echo). */
  onReplace?(text: string): void;
  /** Final SSE event of a turn: one periodic profile question. */
  onProbe?(question: ProfileProbeQuestion): void;
  onDone(): void;
  onWorkbenchArtifact?(value: {workbenchId: string; artifactId: string; title: string}): void;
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

export interface StreamChatOptions {
  workbenchId?: string;
  workspaceDir?: string;
  references?: ChatEntityRef[];
  apiConnectionId?: string;
}

export async function streamChat(
  message: string,
  handlers: ChatHandlers,
  sessionId?: string,
  optionsOrWorkbenchId?: string | StreamChatOptions,
): Promise<void> {
  const opts: StreamChatOptions =
    typeof optionsOrWorkbenchId === "string"
      ? { workbenchId: optionsOrWorkbenchId }
      : (optionsOrWorkbenchId ?? {});
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", ...userHeaders() },
    body: JSON.stringify({
      message,
      sessionId,
      ...(opts.workbenchId ? { workbenchId: opts.workbenchId } : {}),
      ...(opts.workspaceDir ? { workspaceDir: opts.workspaceDir } : {}),
      ...(opts.references?.length ? { references: opts.references } : {}),
      ...(opts.apiConnectionId ? { apiConnectionId: opts.apiConnectionId } : {}),
    }),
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
      else if (event.type === "replace") handlers.onReplace?.(String(event.text ?? ""));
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
      } else if (event.type === "done") {
        handlers.onDone();
        const a = event.workbenchArtifact as Record<string, unknown> | undefined;
        if (event.delivery === "PASS" && a?.kind === "markdown" && typeof a.workbenchId === "string" &&
            typeof a.artifactId === "string" && /^wba_[a-f0-9]{16}$/.test(a.artifactId) &&
            typeof a.title === "string" && a.title.trim() && typeof a.sha256 === "string" &&
            /^[a-f0-9]{64}$/.test(a.sha256) && typeof a.bytes === "number" && a.bytes > 0) {
          handlers.onWorkbenchArtifact?.({workbenchId: a.workbenchId, artifactId: a.artifactId, title: a.title});
        }
      }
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


export async function createChatSession(
  titleOrOptions:
    | string
    | { title?: string; workspaceDir?: string; automationId?: string; apiConnectionId?: string } = "新会话",
): Promise<ChatSession> {
  const payload =
    typeof titleOrOptions === "string" ? { title: titleOrOptions } : titleOrOptions;
  const body = await request<{ session: ChatSession }>("/api/chat/sessions", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return body.session;
}

export async function updateChatSessionWorkspace(sessionId: string, workspaceDir: string): Promise<ChatSession> {
  const body = await request<{ session: ChatSession }>(`/api/chat/sessions/${encodeURIComponent(sessionId)}`, {
    method: "PATCH",
    body: JSON.stringify({ workspaceDir }),
  });
  return body.session;
}

export async function updateChatSessionApiConnection(
  sessionId: string,
  apiConnectionId: string | null,
): Promise<ChatSession> {
  const body = await request<{ session: ChatSession }>(`/api/chat/sessions/${encodeURIComponent(sessionId)}`, {
    method: "PATCH",
    body: JSON.stringify({ apiConnectionId }),
  });
  return body.session;
}

export async function getChatMessages(sessionId: string): Promise<ChatMessage[]> {
  const body = await request<{ messages: ChatMessage[] }>(
    `/api/chat/sessions/${encodeURIComponent(sessionId)}/messages`,
  );
  return body.messages;
}

/** Branch a conversation at an arbitrary message (copy all messages up to it). */
export async function forkChatSession(
  sessionId: string,
  messageId: string,
  title?: string,
): Promise<{ session: ChatSession; messages: ChatMessage[] }> {
  return request<{ session: ChatSession; messages: ChatMessage[] }>(
    `/api/chat/sessions/${encodeURIComponent(sessionId)}/fork`,
    { method: "POST", body: JSON.stringify({ messageId, ...(title ? { title } : {}) }) },
  );
}

export async function recordChatSlashTurn(
  sessionId: string | undefined,
  command: string,
  reply: string,
  workspaceDir?: string,
): Promise<{ sessionId: string; messages: ChatMessage[] }> {
  const target = sessionId ? encodeURIComponent(sessionId) : "current";
  return request<{ sessionId: string; messages: ChatMessage[] }>(`/api/chat/sessions/${target}/slash`, {
    method: "POST",
    body: JSON.stringify({ command, reply, workspaceDir }),
  });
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

// -------------------------------------------------- workspaces, sources, automations & personal evolution

export async function getWorkspaces(dir?: string): Promise<WorkspacesResponse> {
  const qs = dir !== undefined ? `?dir=${encodeURIComponent(dir)}` : "";
  return request<WorkspacesResponse>(`/api/workspaces${qs}`);
}

export async function validateWorkspace(path: string, createIfMissing = true): Promise<{
  path: string;
  recentWorkspaces: string[];
}> {
  const res = await request<{
    path?: string;
    workspace?: { path: string };
    recentWorkspaces?: string[];
  }>("/api/workspaces/validate", {
    method: "POST",
    body: JSON.stringify({ path, createIfMissing }),
  });
  return {
    path: res.workspace?.path ?? res.path ?? path,
    recentWorkspaces: res.recentWorkspaces ?? [],
  };
}

export async function listSources(): Promise<Source[]> {
  const body = await request<{ sources: Source[] }>("/api/sources");
  return body.sources;
}

export async function updateSource(
  id: string,
  patch: {
    name?: string;
    url?: string;
    productUrl?: string;
    query?: string;
    keyword?: string;
    path?: string;
    maxItems?: number;
    watch?: boolean;
    secret?: string;
    resetSeen?: boolean;
    config?: Record<string, unknown>;
  },
): Promise<Source> {
  const body = await request<{ source: Source }>(`/api/sources/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  return body.source;
}

export async function deleteSource(id: string): Promise<{ removedId: string; detachedMonitors: number }> {
  return request(`/api/sources/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function pollSource(id: string): Promise<{ fetched: number; newEvents: number }> {
  return request(`/api/sources/${encodeURIComponent(id)}/poll`, { method: "POST" });
}

export async function listAutomations(): Promise<{
  automations: AutomationItem[];
  monitors: Monitor[];
  schedules: Schedule[];
}> {
  return request("/api/automations");
}

export async function createAutomation(body: Record<string, unknown>): Promise<{
  kind: "monitor" | "schedule";
  monitor?: Monitor;
  schedule?: Schedule;
}> {
  return request("/api/automations", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function updateAutomation(
  id: string,
  patch: Record<string, unknown>,
): Promise<{
  kind: "monitor" | "schedule";
  monitor?: Monitor;
  schedule?: Schedule;
}> {
  return request(`/api/automations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function deleteAutomation(id: string): Promise<void> {
  await request(`/api/automations/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function runAutomationNow(id: string): Promise<{
  kind: "monitor" | "schedule";
  task?: Task;
  polled?: number;
  newEvents?: number;
}> {
  return request(`/api/automations/${encodeURIComponent(id)}/run`, { method: "POST" });
}

export async function ensureAutomationChat(id: string): Promise<ChatSession> {
  const body = await request<{ ok: boolean; session: ChatSession }>(
    `/api/automations/${encodeURIComponent(id)}/ensure-chat`,
    { method: "POST" },
  );
  return body.session;
}

export async function cloneAutomation(id: string): Promise<{
  id: string;
  kind: "monitor" | "schedule";
  monitor?: Monitor;
  schedule?: Schedule;
}> {
  return request(`/api/automations/${encodeURIComponent(id)}/clone`, { method: "POST" });
}

export async function queryTasks(params: {
  status?: TaskStatus | "all";
  monitorId?: string;
  scheduleId?: string;
  bookmarked?: boolean;
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<{ tasks: Task[]; total: number; limit: number; offset: number }> {
  const search = new URLSearchParams();
  if (params.status && params.status !== "all") search.set("status", params.status);
  if (params.monitorId) search.set("monitorId", params.monitorId);
  if (params.scheduleId) search.set("scheduleId", params.scheduleId);
  if (params.bookmarked) search.set("bookmarked", "1");
  if (params.q?.trim()) search.set("q", params.q.trim());
  if (typeof params.limit === "number") search.set("limit", String(params.limit));
  if (typeof params.offset === "number") search.set("offset", String(params.offset));
  const qs = search.toString();
  return request(`/api/tasks${qs ? `?${qs}` : ""}`);
}

export async function getTaskDetail(id: string): Promise<{ task: Task; runs: RunRecord[] }> {
  return request(`/api/tasks/${encodeURIComponent(id)}`);
}

export async function getNotifications(limit = 40): Promise<{
  notifications: OutboxMessage[];
  unread: number;
  pendingApproval: number;
}> {
  const res = await request<{
    items?: OutboxMessage[];
    notifications?: OutboxMessage[];
    unreadCount?: number;
    unread?: number;
    pendingApprovalCount?: number;
    pendingApproval?: number;
  }>(`/api/notifications?limit=${limit}`);
  return {
    notifications: res.items ?? res.notifications ?? [],
    unread: res.unreadCount ?? res.unread ?? 0,
    pendingApproval: res.pendingApprovalCount ?? res.pendingApproval ?? 0,
  };
}

export async function markNotificationsRead(ids?: string[]): Promise<{ updated: number; unread: number }> {
  const res = await request<{ marked?: number; updated?: number; unreadCount?: number; unread?: number }>(
    "/api/notifications/read",
    {
      method: "POST",
      body: JSON.stringify(ids?.length ? { ids } : {}),
    },
  );
  return {
    updated: res.marked ?? res.updated ?? 0,
    unread: res.unreadCount ?? res.unread ?? 0,
  };
}

function normalizeSkill(raw: Record<string, unknown>): CustomSkill {
  return {
    id: String(raw.id ?? ""),
    name: String(raw.name ?? ""),
    icon: typeof raw.icon === "string" && raw.icon ? raw.icon : "⚡",
    description: String(raw.description ?? raw.summary ?? ""),
    prompt: String(raw.prompt ?? raw.instructions ?? ""),
    triggerHint: typeof raw.triggerHint === "string" ? raw.triggerHint : undefined,
    enabled: raw.enabled !== false,
    origin: raw.origin === "synthesized" ? "synthesized" : "manual",
    usageCount: Number(raw.usageCount ?? 0),
    createdAt: String(raw.createdAt ?? ""),
    updatedAt: String(raw.updatedAt ?? ""),
  };
}

function normalizePlaybook(raw: Record<string, unknown>): AgentPlaybook {
  return {
    id: String(raw.id ?? ""),
    pluginId: String(raw.pluginId ?? "core"),
    toolName: typeof raw.toolName === "string" ? raw.toolName : undefined,
    title: String(raw.title ?? ""),
    rule: String(raw.rule ?? raw.guidance ?? ""),
    failurePattern: typeof raw.failurePattern === "string" ? raw.failurePattern : typeof raw.symptom === "string" ? raw.symptom : undefined,
    enabled: raw.enabled !== false,
    hitCount: Number(raw.hitCount ?? 0),
    createdAt: String(raw.createdAt ?? ""),
    updatedAt: String(raw.updatedAt ?? ""),
  };
}

export async function getPersonalEvolution(): Promise<PersonalEvolutionSnapshot> {
  const res = await request<{
    telemetry: PersonalTelemetrySummary;
    proposals?: InternalEvolutionProposal[];
    skills?: Array<Record<string, unknown>>;
    playbooks?: Array<Record<string, unknown>>;
    dynamicPlugins?: PersonalEvolutionSnapshot["dynamicPlugins"];
  }>("/api/evolution/personal");
  return {
    telemetry: res.telemetry,
    proposals: res.proposals ?? [],
    skills: (res.skills ?? []).map(normalizeSkill),
    playbooks: (res.playbooks ?? []).map(normalizePlaybook),
    dynamicPlugins: res.dynamicPlugins ?? [],
  };
}

export async function analyzePersonalEvolution(): Promise<{
  created: InternalEvolutionProposal[];
  proposals: InternalEvolutionProposal[];
  telemetry: PersonalTelemetrySummary;
}> {
  return request("/api/evolution/personal/analyze", { method: "POST" });
}

export async function approvePersonalProposal(id: string): Promise<InternalEvolutionProposal> {
  const body = await request<{ proposal: InternalEvolutionProposal }>(
    `/api/evolution/personal/proposals/${encodeURIComponent(id)}/approve`,
    { method: "POST" },
  );
  return body.proposal;
}

export async function rejectPersonalProposal(id: string): Promise<InternalEvolutionProposal> {
  const body = await request<{ proposal: InternalEvolutionProposal }>(
    `/api/evolution/personal/proposals/${encodeURIComponent(id)}/reject`,
    { method: "POST" },
  );
  return body.proposal;
}

export async function rollbackPersonalProposal(id: string): Promise<InternalEvolutionProposal> {
  const body = await request<{ proposal: InternalEvolutionProposal }>(
    `/api/evolution/personal/proposals/${encodeURIComponent(id)}/rollback`,
    { method: "POST" },
  );
  return body.proposal;
}

export async function createCustomSkill(input: {
  name: string;
  icon?: string;
  description?: string;
  prompt: string;
  triggerHint?: string;
}): Promise<CustomSkill> {
  const body = await request<{ skill: CustomSkill }>("/api/evolution/personal/skills", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return body.skill;
}

export async function updateCustomSkill(
  id: string,
  patch: Partial<Pick<CustomSkill, "name" | "icon" | "description" | "prompt" | "triggerHint" | "enabled">>,
): Promise<CustomSkill> {
  const body = await request<{ skill: CustomSkill }>(
    `/api/evolution/personal/skills/${encodeURIComponent(id)}`,
    { method: "PATCH", body: JSON.stringify(patch) },
  );
  return body.skill;
}

export async function deleteCustomSkill(id: string): Promise<void> {
  await request(`/api/evolution/personal/skills/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function createPlaybook(input: {
  pluginId?: string;
  toolName?: string;
  title: string;
  rule: string;
  failurePattern?: string;
}): Promise<AgentPlaybook> {
  const body = await request<{ playbook: AgentPlaybook }>("/api/evolution/personal/playbooks", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return body.playbook;
}

export async function updatePlaybook(
  id: string,
  patch: Partial<Pick<AgentPlaybook, "pluginId" | "toolName" | "title" | "rule" | "failurePattern" | "enabled">>,
): Promise<AgentPlaybook> {
  const body = await request<{ playbook: AgentPlaybook }>(
    `/api/evolution/personal/playbooks/${encodeURIComponent(id)}`,
    { method: "PATCH", body: JSON.stringify(patch) },
  );
  return body.playbook;
}

export async function deletePlaybook(id: string): Promise<void> {
  await request(`/api/evolution/personal/playbooks/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function proposeDynamicPlugin(input: {
  pluginId: string;
  name: string;
  description: string;
  code: string;
  autoApprove?: boolean;
}): Promise<{ proposal?: InternalEvolutionProposal; plugins: PluginView[] }> {
  return request("/api/evolution/personal/dynamic-plugin", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function reloadDynamicPlugins(): Promise<{ loaded: string[]; errors: string[]; plugins: PluginView[] }> {
  return request("/api/plugins/reload-dynamic", { method: "POST" });
}

// -------------------------------------------- Personal Activity & Companion Pet

export async function getActivities(options?: {
  date?: string;
  days?: number;
  kind?: ActivityKind;
  limit?: number;
}): Promise<{ date: string; journalPath: string; entries: ActivityEntry[] }> {
  const qs = new URLSearchParams();
  if (options?.date) qs.set("date", options.date);
  if (options?.days) qs.set("days", String(options.days));
  if (options?.kind) qs.set("kind", options.kind);
  if (options?.limit) qs.set("limit", String(options.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return request(`/api/activities${suffix}`);
}

export async function scanActivities(): Promise<{
  added: number;
  entries: ActivityEntry[];
  feishuError?: string;
}> {
  return request("/api/activities/scan", { method: "POST" });
}

export async function getPetState(): Promise<PetState> {
  const body = await request<{ ok: boolean; pet: PetState }>("/api/pet/state");
  return body.pet;
}

export async function savePetAvatar(input: {
  name?: string;
  avatarMode?: "default" | "custom";
  imageDataUrl?: string;
}): Promise<{ ok: boolean; customAvatarUrl?: string }> {
  return request("/api/pet/avatar", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function resetPetAvatar(): Promise<void> {
  await request("/api/pet/avatar", { method: "DELETE" });
}

export async function getPetAnimations(): Promise<import("./types").PetAnimationsSnapshot> {
  return request("/api/pet/animations");
}

export async function getPetAnimationJob(): Promise<{
  job: import("./types").PetAnimationJobState;
  videoApi: import("./types").PetAnimationsSnapshot["videoApi"];
}> {
  return request("/api/pet/animations/job");
}

export async function generateCustomPetAnimations(input?: {
  imageDataUrl?: string;
  sceneIds?: string[];
}): Promise<{ ok: boolean; job: import("./types").PetAnimationJobState }> {
  return request("/api/pet/animations/generate", {
    method: "POST",
    body: JSON.stringify(input ?? {}),
  });
}

/** Desktop-pet chat goes through the main chat orchestrator (dedicated "🐾 Heron 桌宠陪伴" session). */
export async function chatWithPet(
  message: string,
): Promise<{ ok: boolean; reply: string; action: PetAction; sessionId?: string; needsModel?: boolean }> {
  return request("/api/pet/chat", {
    method: "POST",
    body: JSON.stringify({ message }),
  });
}

/** Progress checkpoint of one task (null when the task never started a checkpointed run). */
export async function getTaskCheckpoint(taskId: string): Promise<import("./types").TaskCheckpointView | null> {
  const body = await request<{ ok: boolean; checkpoint: import("./types").TaskCheckpointView | null }>(
    `/api/tasks/${encodeURIComponent(taskId)}/checkpoint`,
  );
  return body.checkpoint ?? null;
}

/** Tasks that are running or were interrupted and will resume from their checkpoint. */
export async function getActiveCheckpoints(): Promise<import("./types").ActiveTaskCheckpoint[]> {
  const body = await request<{ ok: boolean; checkpoints: import("./types").ActiveTaskCheckpoint[] }>(
    "/api/checkpoints/active",
  );
  return body.checkpoints ?? [];
}
