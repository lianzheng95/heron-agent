import crypto from "node:crypto";
import { SafeFetchError, assertPublicUrl } from "../../net.js";
import { fetchWithSafeRedirects } from "../http-kit.js";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext, ToolExecutionResult } from "../types.js";
import { USER_AGENT } from "../../version.js";

export const DEFAULT_TODOIST_API_BASE = "https://api.todoist.com/rest/v2";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 2;

export type TodoistMode = "due" | "overdue" | "project" | "filter" | "all";

export interface TodoistFetchOptions {
  apiBaseUrl?: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  now?: Date;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface TodoistTask {
  id: string;
  content: string;
  description: string;
  projectId?: string;
  priority: 1 | 2 | 3 | 4;
  labels: string[];
  dueDate?: string;
  dueString?: string;
  isRecurring: boolean;
  isOverdue: boolean;
  isDueToday: boolean;
  url: string;
  createdAt?: string;
}

export interface TodoistProject {
  id: string;
  name: string;
  isInbox: boolean;
}

export class TodoistApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "TodoistApiError";
    this.status = status;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === "" || typeof value === "boolean") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBaseUrl(raw: unknown): string {
  const explicit = str(raw).replace(/\/+$/, "");
  return explicit || DEFAULT_TODOIST_API_BASE;
}

function resolveToken(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate =
    str(explicit) || str(config.token) || str(process.env.TODOIST_API_TOKEN) || str(process.env.TODOIST_TOKEN);
  return candidate || undefined;
}

export function normalizeTodoistMode(raw: unknown): TodoistMode {
  const value = str(raw).toLowerCase();
  if (value === "due" || value === "overdue" || value === "project" || value === "filter" || value === "all") {
    return value;
  }
  return "due";
}

export function normalizeTodoistPriority(raw: unknown): 1 | 2 | 3 | 4 {
  const clamped = clampInt(raw, 1, 1, 4);
  return clamped as 1 | 2 | 3 | 4;
}

export function formatTodoistPriority(priority: 1 | 2 | 3 | 4): string {
  if (priority === 4) return "P1 (紧急)";
  if (priority === 3) return "P2 (高)";
  if (priority === 2) return "P3 (中)";
  return "P4";
}

/**
 * Parse a bare Todoist project ID or a Todoist project URL
 * (`https://app.todoist.com/app/project/work-2203306141` or `.../project/2203306141`).
 * Rejects path traversal and invalid characters.
 */
export function parseTodoistProjectId(raw: unknown): string | undefined {
  let text = str(raw);
  if (!text) return undefined;
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      const parts = url.pathname.split("/").filter(Boolean);
      const idx = parts.findIndex((seg) => seg.toLowerCase() === "project");
      if (idx < 0 || !parts[idx + 1]) return undefined;
      let slug = parts[idx + 1];
      // Todoist web URLs often look like `/app/project/work-2203306141` or `/app/project/work-6cV...`
      const hyphenIdx = slug.lastIndexOf("-");
      if (hyphenIdx >= 0 && hyphenIdx < slug.length - 1) {
        slug = slug.slice(hyphenIdx + 1);
      }
      text = slug;
    } catch {
      return undefined;
    }
  }
  if (!/^[A-Za-z0-9_]{1,64}$/.test(text)) return undefined;
  return text;
}

/** Strict YYYY-MM-DD date validation (rejects calendar rollover like 2026-02-31). */
export function isValidIsoDate(raw: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function localDayString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function evaluateDueStatus(dueDate: string | undefined, now: Date): { isOverdue: boolean; isDueToday: boolean; sortMs: number } {
  if (!dueDate) return { isOverdue: false, isDueToday: false, sortMs: Number.POSITIVE_INFINITY };
  const todayStr = localDayString(now);
  if (/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    const isOverdue = dueDate < todayStr;
    const isDueToday = dueDate === todayStr;
    const parsed = Date.parse(`${dueDate}T23:59:59Z`);
    return { isOverdue, isDueToday, sortMs: Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY };
  }
  const ms = Date.parse(dueDate);
  if (!Number.isFinite(ms)) return { isOverdue: false, isDueToday: false, sortMs: Number.POSITIVE_INFINITY };
  const dayPart = dueDate.slice(0, 10);
  const isOverdue = ms < now.getTime();
  const isDueToday = dayPart === todayStr;
  return { isOverdue, isDueToday, sortMs: ms };
}

export function resolveProjectFromContext(
  context: Pick<PluginToolContext, "config" | "store">,
  explicit?: unknown,
): string | undefined {
  const direct = parseTodoistProjectId(explicit);
  if (direct) return direct;
  const fromConfig = parseTodoistProjectId(context.config.defaultProjectId);
  if (fromConfig) return fromConfig;
  for (const source of context.store.listSources()) {
    if (source.type !== "todoist") continue;
    const fromSource = parseTodoistProjectId(source.config.projectId);
    if (fromSource) return fromSource;
  }
  return undefined;
}

/**
 * Resilient HTTP request against Todoist REST API with SSRF guard, Bearer auth,
 * timeout, idempotency key on POST, bounded retries on 502/503/504/429/network errors,
 * and clear Chinese error messages.
 */
export async function todoistRequestJson<T>(
  endpointPath: string,
  options: TodoistFetchOptions & { method?: "GET" | "POST"; body?: unknown; idempotencyKey?: string } = {},
): Promise<T> {
  const token = str(options.token);
  if (!token) {
    throw new TodoistApiError("尚未配置 Todoist API Token：请在「插件 → Todoist 待办事项」填入个人 API Token。");
  }

  const base = normalizeBaseUrl(options.apiBaseUrl);
  const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;
  if (!options.skipPublicUrlCheck) {
    await assertPublicUrl(url);
  }

  const method = options.method ?? "GET";
  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleepImpl ?? defaultSleep;
  const timeoutMs = clampInt(options.timeoutMs, DEFAULT_TIMEOUT_MS, 500, 60_000);
  const headers: Record<string, string> = {
    accept: "application/json",
    authorization: `Bearer ${token}`,
    "user-agent": `${USER_AGENT} (local personal agent)`,
  };
  let serializedBody: string | undefined;
  if (method === "POST" && options.body !== undefined) {
    headers["content-type"] = "application/json";
    headers["x-request-id"] = options.idempotencyKey || crypto.randomUUID();
    serializedBody = JSON.stringify(options.body);
  }

  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const { response } = await fetchWithSafeRedirects(url, {
        method,
        headers,
        body: serializedBody,
        timeoutMs,
        providerLabel: "Todoist",
        fetchImpl: doFetch,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      });

      if (response.ok) {
        try {
          return (await response.json()) as T;
        } catch {
          throw new TodoistApiError(`Todoist 返回了无法解析的 JSON（HTTP ${response.status}）`, response.status);
        }
      }

      if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }

      if (response.status === 400) {
        const detail = (await response.text().catch(() => "")).trim().slice(0, 160);
        throw new TodoistApiError(`Todoist 请求参数无效（HTTP 400）${detail ? `：${detail}` : ""}`, 400);
      }
      if (response.status === 401) {
        throw new TodoistApiError(
          "Todoist API Token 无效或已过期：请在「插件 → Todoist 待办事项」检查凭据。",
          401,
        );
      }
      if (response.status === 403) {
        throw new TodoistApiError("Todoist 拒绝访问（HTTP 403）：请检查 Token 权限或项目归属。", 403);
      }
      if (response.status === 404) {
        throw new TodoistApiError("找不到对应的 Todoist 项目或资源（HTTP 404），请检查项目 ID。", 404);
      }
      if (response.status === 429) {
        const retryAfter = clampInt(response.headers.get("retry-after"), 1, 1, 5);
        if (attempt < MAX_RETRIES) {
          await sleep(retryAfter * 1000);
          continue;
        }
        throw new TodoistApiError("Todoist API 触发限流（HTTP 429），请稍后重试。", 429);
      }

      throw new TodoistApiError(`Todoist API 请求失败（HTTP ${response.status}）`, response.status);
    } catch (error) {
      if (error instanceof TodoistApiError || error instanceof SafeFetchError) throw error;
      lastError = error;
      if (attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError ?? "network error");
  throw new TodoistApiError(`连接 Todoist 失败：${msg}`);
}

/**
 * Normalize Todoist REST v2 array payloads or API v1 `{ results: [...] }` envelopes
 * into deduplicated, sorted, filtered active tasks.
 */
export function normalizeTodoistTasks(
  raw: unknown,
  options: {
    mode?: TodoistMode;
    minPriority?: number;
    label?: string;
    query?: string;
    limit?: number;
    now?: Date;
  } = {},
): TodoistTask[] {
  let rows: unknown[];
  if (Array.isArray(raw)) {
    rows = raw;
  } else {
    const obj = asRecord(raw);
    rows = Array.isArray(obj?.results) ? obj.results : [];
  }

  const mode = options.mode ?? "all";
  const minPriority = normalizeTodoistPriority(options.minPriority ?? 1);
  const labelFilter = str(options.label).replace(/^@/, "").toLowerCase();
  const query = str(options.query).toLowerCase();
  const limit = clampInt(options.limit, 20, 1, 50);
  const now = options.now ?? new Date();

  const candidates: Array<{ task: TodoistTask; sortMs: number }> = [];
  const seen = new Set<string>();

  for (const entry of rows) {
    const item = asRecord(entry);
    if (!item) continue;
    if (item.is_completed === true || item.checked === true) continue;

    const rawId = item.id;
    const id =
      typeof rawId === "string"
        ? rawId.trim()
        : typeof rawId === "number" && Number.isFinite(rawId)
          ? String(Math.floor(rawId))
          : "";
    const content = str(item.content);
    if (!id || !content || seen.has(id)) continue;

    const priority = normalizeTodoistPriority(item.priority);
    if (priority < minPriority) continue;

    const labels = Array.isArray(item.labels)
      ? item.labels.map((l) => str(l)).filter(Boolean)
      : [];
    if (labelFilter && !labels.some((l) => l.toLowerCase() === labelFilter)) continue;

    const description = str(item.description).replace(/\r\n/g, "\n").slice(0, 2_000);
    const dueObj = asRecord(item.due);
    const dueDate = str(dueObj?.datetime) || str(dueObj?.date) || undefined;
    const dueString = str(dueObj?.string) || undefined;
    const isRecurring = Boolean(dueObj?.is_recurring);
    const dueEval = evaluateDueStatus(dueDate, now);

    if (mode === "overdue" && !dueEval.isOverdue) continue;
    if (mode === "due" && !dueEval.isOverdue && !dueEval.isDueToday) continue;

    if (query) {
      const haystack = `${content}\n${description}\n${labels.join(" ")}\n${dueString ?? ""}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }

    const rawUrl = str(item.url);
    const url = /^https?:\/\//i.test(rawUrl)
      ? rawUrl
      : `https://app.todoist.com/app/task/${encodeURIComponent(id)}`;
    const createdRaw = str(item.created_at) || str(item.added_at);
    const createdAt = createdRaw && Number.isFinite(Date.parse(createdRaw)) ? new Date(createdRaw).toISOString() : undefined;

    seen.add(id);
    candidates.push({
      sortMs: dueEval.sortMs,
      task: {
        id,
        content,
        description,
        projectId: str(item.project_id) || undefined,
        priority,
        labels,
        dueDate,
        dueString,
        isRecurring,
        isOverdue: dueEval.isOverdue,
        isDueToday: dueEval.isDueToday,
        url,
        createdAt,
      },
    });
  }

  candidates.sort((a, b) => {
    if (a.task.isOverdue !== b.task.isOverdue) return a.task.isOverdue ? -1 : 1;
    if (a.sortMs !== b.sortMs) return a.sortMs - b.sortMs;
    if (a.task.priority !== b.task.priority) return b.task.priority - a.task.priority;
    return a.task.id.localeCompare(b.task.id);
  });

  return candidates.slice(0, limit).map((entry) => entry.task);
}

export function normalizeTodoistProjects(raw: unknown): TodoistProject[] {
  let rows: unknown[];
  if (Array.isArray(raw)) {
    rows = raw;
  } else {
    const obj = asRecord(raw);
    rows = Array.isArray(obj?.results) ? obj.results : [];
  }
  const out: TodoistProject[] = [];
  for (const entry of rows) {
    const obj = asRecord(entry);
    if (!obj) continue;
    const id = typeof obj.id === "string" ? obj.id.trim() : typeof obj.id === "number" ? String(obj.id) : "";
    const name = str(obj.name);
    if (!id || !name) continue;
    out.push({ id, name, isInbox: Boolean(obj.is_inbox_project) });
  }
  return out;
}

function taskToItem(task: TodoistTask): SourceItem {
  const statusTag = task.isOverdue ? "[已逾期]" : task.isDueToday ? "[今日到期]" : "";
  const priorityTag = task.priority >= 3 ? `[${formatTodoistPriority(task.priority)}]` : "";
  const prefix = [statusTag, priorityTag].filter(Boolean).join(" ");
  const meta = [
    `优先级: ${formatTodoistPriority(task.priority)}`,
    task.dueDate ? `截止: ${task.dueDate}${task.dueString ? ` (${task.dueString})` : ""}` : "无截止日期",
    task.isRecurring ? "周期任务" : "",
    task.labels.length ? `标签: ${task.labels.map((l) => `@${l}`).join(" ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    externalId: `todoist:${task.id}:${task.dueDate || "nodue"}`,
    title: `${prefix ? `${prefix} ` : ""}${task.content}`.slice(0, 200),
    url: task.url,
    abstract: [meta, task.description].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
    publishedAt: task.createdAt,
  };
}

export async function fetchTodoistTasks(
  params: {
    mode?: TodoistMode;
    projectId?: string;
    filter?: string;
    label?: string;
    query?: string;
    minPriority?: number;
    limit?: number;
  } = {},
  options: TodoistFetchOptions = {},
): Promise<{ mode: TodoistMode; tasks: TodoistTask[] }> {
  const mode = normalizeTodoistMode(params.mode);
  const queryParams = new URLSearchParams();

  if (mode === "project") {
    const projectId = parseTodoistProjectId(params.projectId);
    if (!projectId) {
      throw new TodoistApiError("项目模式需要提供有效的 Todoist 项目 ID 或项目链接。");
    }
    queryParams.set("project_id", projectId);
  } else if (mode === "filter") {
    const filter = str(params.filter);
    if (!filter) {
      throw new TodoistApiError("筛选模式需要提供 Todoist 筛选表达式（例如 today | overdue 或 p1）。");
    }
    queryParams.set("filter", filter);
  } else if (mode === "due") {
    queryParams.set("filter", "today | overdue");
  } else if (mode === "overdue") {
    queryParams.set("filter", "overdue");
  } else {
    const projectId = parseTodoistProjectId(params.projectId);
    if (projectId) queryParams.set("project_id", projectId);
    const filter = str(params.filter);
    if (filter) queryParams.set("filter", filter);
  }

  const label = str(params.label).replace(/^@/, "");
  if (label && !queryParams.has("filter")) {
    queryParams.set("label", label);
  }

  const qs = queryParams.toString();
  const endpoint = qs ? `/tasks?${qs}` : "/tasks";
  const payload = await todoistRequestJson<unknown>(endpoint, { ...options, method: "GET" });

  return {
    mode,
    tasks: normalizeTodoistTasks(payload, {
      mode: mode === "due" || mode === "overdue" ? mode : "all",
      minPriority: params.minPriority,
      label: label || undefined,
      query: params.query,
      limit: params.limit,
      now: options.now,
    }),
  };
}

export async function createTodoistTask(
  params: {
    content: string;
    description?: string;
    dueString?: string;
    dueDate?: string;
    priority?: number;
    projectId?: string;
    labels?: string[];
  },
  options: TodoistFetchOptions = {},
): Promise<TodoistTask> {
  const content = str(params.content);
  if (!content) throw new TodoistApiError("新增 Todoist 任务需要提供非空标题 content。");

  const body: Record<string, unknown> = { content: content.slice(0, 500) };
  const description = str(params.description);
  if (description) body.description = description.slice(0, 4_000);

  const dueDate = str(params.dueDate);
  const dueString = str(params.dueString);
  if (dueDate) {
    if (!isValidIsoDate(dueDate)) {
      throw new TodoistApiError(`无效的截止日期「${dueDate}」：请使用 YYYY-MM-DD 格式。`);
    }
    body.due_date = dueDate;
  } else if (dueString) {
    body.due_string = dueString.slice(0, 120);
  }

  if (params.priority !== undefined) {
    body.priority = normalizeTodoistPriority(params.priority);
  }

  if (params.projectId && str(params.projectId)) {
    const projectId = parseTodoistProjectId(params.projectId);
    if (!projectId) throw new TodoistApiError("无效的 Todoist 项目 ID。");
    body.project_id = projectId;
  }

  if (Array.isArray(params.labels)) {
    const cleanLabels = params.labels.map((l) => str(l).replace(/^@/, "")).filter(Boolean).slice(0, 10);
    if (cleanLabels.length) body.labels = cleanLabels;
  }

  const created = await todoistRequestJson<unknown>("/tasks", {
    ...options,
    method: "POST",
    body,
  });
  const normalized = normalizeTodoistTasks([created], { limit: 1, now: options.now });
  if (!normalized.length) {
    throw new TodoistApiError("Todoist 创建任务成功但返回结构无法解析。");
  }
  return normalized[0];
}

export async function fetchTodoistSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<TodoistFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<SourceItem[]> {
  const mode = normalizeTodoistMode(source.config.mode);
  const projectId =
    parseTodoistProjectId(source.config.projectId) ?? parseTodoistProjectId(pluginConfig.defaultProjectId);
  if (mode === "project" && !projectId) {
    throw new TodoistApiError("Todoist 项目来源缺少有效的项目 ID。");
  }
  const { tasks } = await fetchTodoistTasks(
    {
      mode,
      projectId,
      filter: str(source.config.filter) || undefined,
      label: str(source.config.label) || undefined,
      query: str(source.config.query) || undefined,
      minPriority: clampInt(source.config.minPriority, 1, 1, 4),
      limit: clampInt(source.config.maxItems, 15, 1, 50),
    },
    {
      ...options,
      apiBaseUrl: str(pluginConfig.apiBaseUrl) || undefined,
      token: resolveToken(pluginConfig),
    },
  );
  return tasks.map(taskToItem);
}

export async function testTodoistConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<TodoistFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<PluginTestResult> {
  const token = resolveToken(context.config);
  if (!token) {
    return { ok: false, message: "尚未配置 Todoist API Token：请在插件设置中填入后重试。" };
  }
  try {
    const raw = await todoistRequestJson<unknown>("/projects", {
      ...options,
      apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
      token,
      method: "GET",
    });
    const projects = normalizeTodoistProjects(raw);
    const names = projects.slice(0, 3).map((p) => p.name).join("、");
    return {
      ok: true,
      message: `Todoist 连接正常（共 ${projects.length} 个项目${names ? `：${names}` : ""}）`,
      detail: { projectCount: projects.length },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatTaskLine(task: TodoistTask): string {
  const badge = task.isOverdue ? "🔴 逾期" : task.isDueToday ? "🟡 今日" : "⚪ 待办";
  const dueText = task.dueDate ? ` · 截止 ${task.dueDate}${task.dueString ? ` (${task.dueString})` : ""}` : "";
  const labels = task.labels.length ? ` · ${task.labels.map((l) => `@${l}`).join(" ")}` : "";
  const head = `- [${badge} · ${formatTodoistPriority(task.priority)}] ${task.content}${dueText}${labels}`;
  const desc = task.description ? `  ${task.description.replace(/\s+/g, " ").slice(0, 160)}` : "";
  return [head, `  ${task.url}`, desc].filter(Boolean).join("\n");
}

function toolOk(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: false };
}

function toolFail(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: true };
}

export const todoistPlugin: PluginManifest = {
  id: "todoist",
  name: "Todoist 待办事项",
  description: "通过 Todoist REST API 追踪到期/逾期任务与指定项目待办，并支持在对话中快速新建任务。",
  icon: "✅",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "让助理主动提醒即将到期和逾期的关键待办，并在对话里随手把想法记成 Todoist 任务。",
  setupHint: "在 Todoist 设置 → 集成 → 开发者中复制 API Token 填入下方，点击测试连接即可启用。",
  fields: [
    {
      key: "token",
      label: "Todoist API Token",
      type: "password",
      required: true,
      secret: true,
      placeholder: "在 Todoist「设置 → 集成 → 开发者」获取",
      hint: "仅保存在本地 config.json，不返回前端，不传递给子 Worker。",
    },
    {
      key: "defaultProjectId",
      label: "默认项目 ID（可选）",
      type: "text",
      placeholder: "例如 2203306141 或直接粘贴项目链接",
      hint: "对话中新增任务或按项目查询时的默认项目；留空则进入收件箱（Inbox）。",
    },
    {
      key: "apiBaseUrl",
      label: "API 地址（可选）",
      type: "url",
      default: DEFAULT_TODOIST_API_BASE,
      placeholder: DEFAULT_TODOIST_API_BASE,
      hint: "默认 https://api.todoist.com/rest/v2。",
    },
  ],
  source: {
    types: ["todoist"],
    label: "Todoist 待办清单",
    description: "定时轮询今日到期、逾期任务或指定项目/筛选表达式中的待办事项。",
    observe: "poll",
    sourceFields: [
      {
        key: "mode",
        label: "关注范围",
        type: "select",
        default: "due",
        options: [
          { value: "due", label: "今日到期与逾期" },
          { value: "overdue", label: "仅逾期任务" },
          { value: "project", label: "指定项目" },
          { value: "filter", label: "自定义 Todoist 筛选式" },
        ],
      },
      {
        key: "projectId",
        label: "项目 ID 或链接（指定项目模式）",
        type: "text",
        placeholder: "2203306141 或 https://app.todoist.com/app/project/...",
      },
      {
        key: "filter",
        label: "筛选表达式（自定义筛选模式）",
        type: "text",
        placeholder: "例如 today | overdue 或 @work & p1",
      },
      {
        key: "label",
        label: "标签过滤（可选）",
        type: "text",
        placeholder: "work 或 urgent",
      },
      {
        key: "query",
        label: "关键词过滤（可选）",
        type: "text",
        placeholder: "周报、发版",
      },
      {
        key: "minPriority",
        label: "最低优先级（1=P4 普通，4=P1 紧急）",
        type: "number",
        default: 1,
        min: 1,
        max: 4,
      },
      {
        key: "maxItems",
        label: "单次最多抓取条数",
        type: "number",
        default: 15,
        min: 1,
        max: 50,
      },
    ],
    fetch: ({ source, config }) => fetchTodoistSourceItems(source, config),
  },
  tools: [
    {
      name: "todoist_tasks",
      label: "查 Todoist 待办",
      description: "List active Todoist tasks (today/overdue, overdue only, specific project, custom filter, or all).",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["due", "overdue", "project", "filter", "all"], description: "Query scope (default due)" },
          projectId: { type: "string", description: "Project ID or URL (used for project/all mode)" },
          filter: { type: "string", description: "Todoist filter expression (e.g. 'today | overdue', '@work & p1')" },
          label: { type: "string", description: "Filter by label name" },
          query: { type: "string", description: "Substring keyword filter on title/description" },
          minPriority: { type: "number", description: "Minimum API priority 1..4 (4 = P1 urgent, default 1)" },
          limit: { type: "number", description: "Max tasks (1-30, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const explicitProject = str(args.projectId);
        const explicitFilter = str(args.filter);
        const explicitMode = str(args.mode);
        const mode: TodoistMode = explicitMode
          ? normalizeTodoistMode(explicitMode)
          : explicitFilter
            ? "filter"
            : explicitProject
              ? "project"
              : "due";
        let projectId: string | undefined;
        if (explicitProject) {
          projectId = parseTodoistProjectId(explicitProject);
          if (!projectId) return toolFail("Todoist 项目 ID 格式无效，请检查项目编号或链接。");
        } else if (mode === "project") {
          projectId = resolveProjectFromContext(context);
          if (!projectId) return toolFail("项目模式需要提供 projectId，或在插件设置中配置默认项目 ID。");
        }
        try {
          const { tasks } = await fetchTodoistTasks(
            {
              mode,
              projectId,
              filter: explicitFilter || undefined,
              label: str(args.label) || undefined,
              query: str(args.query) || undefined,
              minPriority: clampInt(args.minPriority, 1, 1, 4),
              limit: clampInt(args.limit, 15, 1, 30),
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              token: resolveToken(context.config),
            },
          );
          if (!tasks.length) return toolOk("Todoist 当前没有符合条件的未完成任务。");
          return toolOk(`Todoist 待办（共 ${tasks.length} 条）：\n${tasks.map(formatTaskLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "todoist_add_task",
      label: "新建 Todoist 待办",
      description: "Create a new task in Todoist with optional due date/string, priority (1-4 where 4 is P1 urgent), project, and labels.",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          content: { type: "string", description: "Task title (required)" },
          description: { type: "string", description: "Optional task details/notes" },
          dueString: { type: "string", description: "Natural language due date (e.g. 'tomorrow 9am', 'every Monday')" },
          dueDate: { type: "string", description: "Exact due date in YYYY-MM-DD format" },
          priority: { type: "number", description: "Priority 1..4 (4 = P1 urgent, 1 = normal)" },
          projectId: { type: "string", description: "Optional target project ID or URL" },
          labels: { type: "array", items: { type: "string" }, description: "Optional label names" },
        },
        required: ["content"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const explicitProject = str(args.projectId);
        let projectId: string | undefined;
        if (explicitProject) {
          projectId = parseTodoistProjectId(explicitProject);
          if (!projectId) return toolFail("Todoist 项目 ID 格式无效。");
        } else {
          projectId = parseTodoistProjectId(context.config.defaultProjectId);
        }
        try {
          const task = await createTodoistTask(
            {
              content: str(args.content),
              description: str(args.description) || undefined,
              dueString: str(args.dueString) || undefined,
              dueDate: str(args.dueDate) || undefined,
              priority: args.priority !== undefined ? clampInt(args.priority, 1, 1, 4) : undefined,
              projectId,
              labels: Array.isArray(args.labels) ? args.labels.map(String) : undefined,
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              token: resolveToken(context.config),
            },
          );
          return toolOk(`已创建 Todoist 待办：\n${formatTaskLine(task)}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【Todoist 待办插件】\n" +
    "- 优先突出已逾期与高优先级（P1/P2）待办，明确列出截止时间与建议行动顺序。\n" +
    "- 只有在用户明确要求新增待办时才调用 todoist_add_task，不要在后台监控任务中擅自创建重复任务。",
  chatHint: "可查询 Todoist 到期/逾期与项目待办，并在对话中随时新建任务。",
  test: (context) => testTodoistConnection(context),
};
