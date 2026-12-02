import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import {
  PluginHttpError,
  asRecord,
  clampInt,
  isValidIsoDate,
  localDayString,
  normalizeBaseUrl,
  pluginRequestJson,
  safeHttpUrl,
  str,
  toolFail,
  toolOk,
} from "../http-kit.js";

export const DEFAULT_TICKTICK_CN_BASE = "https://api.dida365.com/open/v1";
export const DEFAULT_TICKTICK_GLOBAL_BASE = "https://api.ticktick.com/open/v1";

export type TickTickRegion = "cn" | "global";
export type TickTickMode = "due" | "overdue" | "all";
export type TickTickPriority = 0 | 1 | 3 | 5;

export interface TickTickFetchOptions {
  apiBaseUrl?: string;
  region?: TickTickRegion;
  accessToken?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  now?: Date;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface TickTickTask {
  id: string;
  projectId: string;
  title: string;
  content: string;
  priority: TickTickPriority;
  status: number;
  tags: string[];
  dueDate?: string;
  isAllDay: boolean;
  isOverdue: boolean;
  isDueToday: boolean;
  url: string;
}

export interface TickTickProject {
  id: string;
  name: string;
  closed: boolean;
}

export function normalizeTickTickRegion(raw: unknown): TickTickRegion {
  return str(raw).toLowerCase() === "global" ? "global" : "cn";
}

export function resolveTickTickBaseUrl(options: { apiBaseUrl?: unknown; region?: unknown }): string {
  const explicit = str(options.apiBaseUrl);
  if (explicit) return normalizeBaseUrl(explicit, DEFAULT_TICKTICK_CN_BASE);
  const region = normalizeTickTickRegion(options.region);
  return region === "global" ? DEFAULT_TICKTICK_GLOBAL_BASE : DEFAULT_TICKTICK_CN_BASE;
}

export function normalizeTickTickMode(raw: unknown): TickTickMode {
  const value = str(raw).toLowerCase();
  if (value === "due" || value === "overdue" || value === "all") return value;
  return "due";
}

/** TickTick priority values: 0=无, 1=低, 3=中, 5=高. */
export function normalizeTickTickPriority(raw: unknown): TickTickPriority {
  const n = clampInt(raw, 0, 0, 5);
  if (n >= 5) return 5;
  if (n >= 3) return 3;
  if (n >= 1) return 1;
  return 0;
}

export function formatTickTickPriority(priority: TickTickPriority): string {
  if (priority === 5) return "高";
  if (priority === 3) return "中";
  if (priority === 1) return "低";
  return "无";
}

/**
 * Parse a bare TickTick/Dida365 project ID or webapp URL (`https://dida365.com/webapp/#p/<id>/tasks`).
 * Rejects traversal and invalid characters.
 */
export function parseTickTickProjectId(raw: unknown): string | undefined {
  let text = str(raw);
  if (!text) return undefined;
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      const hashMatch = /#p\/([^/?#]+)/i.exec(url.hash);
      if (hashMatch?.[1]) {
        text = decodeURIComponent(hashMatch[1]).trim();
      } else {
        const parts = url.pathname.split("/").filter(Boolean);
        const idx = parts.findIndex((seg) => seg.toLowerCase() === "project" || seg.toLowerCase() === "p");
        if (idx < 0 || !parts[idx + 1]) return undefined;
        text = decodeURIComponent(parts[idx + 1]).trim();
      }
    } catch {
      return undefined;
    }
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(text) || text === "." || text === "..") return undefined;
  return text;
}

function resolveAccessToken(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate = str(explicit) || str(config.accessToken) || str(process.env.TICKTICK_ACCESS_TOKEN);
  return candidate || undefined;
}

function normalizeIsoDatetime(raw: string): string {
  // TickTick often returns "+0000" instead of "+00:00".
  return raw.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
}

function parseDueDateInput(raw: string): string | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    if (!isValidIsoDate(text)) return undefined;
    return `${text}T23:59:59+0000`;
  }
  const isoDatePrefix = /^(\d{4}-\d{2}-\d{2})T/.exec(text);
  if (isoDatePrefix && !isValidIsoDate(isoDatePrefix[1])) return undefined;
  const ms = Date.parse(normalizeIsoDatetime(text));
  if (!Number.isFinite(ms)) return undefined;
  return text;
}

function evaluateDueStatus(
  dueDate: string | undefined,
  now: Date,
): { isOverdue: boolean; isDueToday: boolean; sortMs: number } {
  if (!dueDate) return { isOverdue: false, isDueToday: false, sortMs: Number.POSITIVE_INFINITY };
  const todayStr = localDayString(now);
  if (/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    const isOverdue = dueDate < todayStr;
    const isDueToday = dueDate === todayStr;
    const parsed = Date.parse(`${dueDate}T23:59:59Z`);
    return { isOverdue, isDueToday, sortMs: Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY };
  }
  const normalized = normalizeIsoDatetime(dueDate);
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return { isOverdue: false, isDueToday: false, sortMs: Number.POSITIVE_INFINITY };
  const localDay = localDayString(new Date(ms));
  const isOverdue = ms < now.getTime();
  const isDueToday = localDay === todayStr;
  return { isOverdue, isDueToday, sortMs: ms };
}

export async function ticktickRequestJson<T>(
  endpointPath: string,
  options: TickTickFetchOptions & { method?: "GET" | "POST"; body?: unknown } = {},
): Promise<T> {
  const token = str(options.accessToken);
  if (!token) {
    throw new PluginHttpError("尚未配置滴答清单（TickTick）Access Token：请在插件设置中填入 OAuth Access Token。");
  }
  const base = resolveTickTickBaseUrl({ apiBaseUrl: options.apiBaseUrl, region: options.region });
  const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
  };
  let body: string | undefined;
  if (options.method === "POST" && options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const method = options.method ?? "GET";
  return pluginRequestJson<T>(url, {
    method,
    headers,
    body,
    timeoutMs: options.timeoutMs,
    // Never auto-retry non-idempotent POST task creation, which would create duplicate tasks.
    maxRetries: method === "POST" ? 0 : undefined,
    providerLabel: "滴答清单（TickTick）",
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
}

export function normalizeTickTickProjects(raw: unknown): TickTickProject[] {
  const rows = Array.isArray(raw) ? raw : [];
  const out: TickTickProject[] = [];
  const seen = new Set<string>();
  for (const entry of rows) {
    const obj = asRecord(entry);
    if (!obj) continue;
    const id = str(obj.id);
    const name = str(obj.name);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name, closed: Boolean(obj.closed) });
  }
  return out;
}

export function normalizeTickTickTasks(
  raw: unknown,
  options: {
    mode?: TickTickMode;
    minPriority?: number;
    query?: string;
    limit?: number;
    now?: Date;
    region?: TickTickRegion;
    fallbackProjectId?: string;
  } = {},
): TickTickTask[] {
  let rows: unknown[];
  let defaultProjectId = str(options.fallbackProjectId);
  if (Array.isArray(raw)) {
    rows = raw;
  } else {
    const obj = asRecord(raw);
    rows = Array.isArray(obj?.tasks) ? obj.tasks : [];
    const proj = asRecord(obj?.project);
    if (!defaultProjectId) defaultProjectId = str(proj?.id);
  }

  const mode = options.mode ?? "all";
  const minPriority = clampInt(options.minPriority, 0, 0, 5);
  const query = str(options.query).toLowerCase();
  const limit = clampInt(options.limit, 15, 1, 50);
  const now = options.now ?? new Date();
  const webHost = options.region === "global" ? "https://ticktick.com" : "https://dida365.com";

  const candidates: Array<{ task: TickTickTask; sortMs: number }> = [];
  const seen = new Set<string>();

  for (const entry of rows) {
    const item = asRecord(entry);
    if (!item) continue;

    // Active tasks have status === 0 (2 = completed).
    const status = item.status === undefined ? 0 : Number(item.status);
    if (!Number.isFinite(status) || status !== 0) continue;

    const id = str(item.id);
    const title = str(item.title);
    if (!id || !title || seen.has(id)) continue;

    const priority = normalizeTickTickPriority(item.priority);
    if (priority < minPriority) continue;

    const content = str(item.content).replace(/\r\n/g, "\n").slice(0, 2_000);
    const tags = Array.isArray(item.tags) ? item.tags.map((t) => str(t)).filter(Boolean) : [];
    const dueDate = str(item.dueDate) || undefined;
    const dueEval = evaluateDueStatus(dueDate, now);

    if (mode === "overdue" && !dueEval.isOverdue) continue;
    if (mode === "due" && !dueEval.isOverdue && !dueEval.isDueToday) continue;

    if (query) {
      const haystack = `${title}\n${content}\n${tags.join(" ")}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }

    const projectId = str(item.projectId) || defaultProjectId || "inbox";
    const fallbackUrl = `${webHost}/webapp/#p/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(id)}`;
    const url = safeHttpUrl(item.url, fallbackUrl);

    seen.add(id);
    candidates.push({
      sortMs: dueEval.sortMs,
      task: {
        id,
        projectId,
        title,
        content,
        priority,
        status: 0,
        tags,
        dueDate,
        isAllDay: Boolean(item.isAllDay),
        isOverdue: dueEval.isOverdue,
        isDueToday: dueEval.isDueToday,
        url,
      },
    });
  }

  candidates.sort((a, b) => {
    if (a.task.isOverdue !== b.task.isOverdue) return a.task.isOverdue ? -1 : 1;
    if (a.sortMs !== b.sortMs) return a.sortMs - b.sortMs;
    if (a.task.priority !== b.task.priority) return b.task.priority - a.task.priority;
    return a.task.id.localeCompare(b.task.id);
  });

  return candidates.slice(0, limit).map((c) => c.task);
}

function taskToItem(task: TickTickTask): SourceItem {
  const statusTag = task.isOverdue ? "[已逾期]" : task.isDueToday ? "[今日到期]" : "";
  const priorityTag = task.priority >= 3 ? `[优先级:${formatTickTickPriority(task.priority)}]` : "";
  const prefix = [statusTag, priorityTag].filter(Boolean).join(" ");
  const meta = [
    `优先级: ${formatTickTickPriority(task.priority)}`,
    task.dueDate ? `截止: ${task.dueDate}` : "无截止日期",
    task.tags.length ? `标签: ${task.tags.map((t) => `#${t}`).join(" ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    externalId: `ticktick:${task.id}:${task.dueDate || "nodue"}`,
    title: `${prefix ? `${prefix} ` : ""}${task.title}`.slice(0, 200),
    url: task.url,
    abstract: [meta, task.content].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
    publishedAt: task.dueDate && Number.isFinite(Date.parse(normalizeIsoDatetime(task.dueDate)))
      ? new Date(normalizeIsoDatetime(task.dueDate)).toISOString()
      : undefined,
  };
}

export async function fetchTickTickTasks(
  params: {
    projectId?: string;
    mode?: TickTickMode;
    minPriority?: number;
    query?: string;
    limit?: number;
  } = {},
  options: TickTickFetchOptions = {},
): Promise<{ projectId: string; mode: TickTickMode; tasks: TickTickTask[] }> {
  const projectId = parseTickTickProjectId(params.projectId);
  if (!projectId) {
    throw new PluginHttpError("滴答清单查询需要提供有效的清单 ID（projectId），或在插件设置中配置默认清单 ID。");
  }
  const mode = normalizeTickTickMode(params.mode);
  const raw = await ticktickRequestJson<unknown>(`/project/${encodeURIComponent(projectId)}/data`, {
    ...options,
    method: "GET",
  });
  const tasks = normalizeTickTickTasks(raw, {
    mode,
    minPriority: params.minPriority,
    query: params.query,
    limit: params.limit,
    now: options.now,
    region: normalizeTickTickRegion(options.region),
    fallbackProjectId: projectId,
  });
  return { projectId, mode, tasks };
}

export async function createTickTickTask(
  params: {
    title: string;
    content?: string;
    projectId?: string;
    dueDate?: string;
    priority?: number;
  },
  options: TickTickFetchOptions = {},
): Promise<TickTickTask> {
  const title = str(params.title);
  if (!title) {
    throw new PluginHttpError("新增滴答清单任务需要提供非空标题 title。");
  }
  const body: Record<string, unknown> = { title: title.slice(0, 500) };

  const content = str(params.content);
  if (content) body.content = content.slice(0, 4_000);

  if (params.projectId !== undefined && str(params.projectId)) {
    const projectId = parseTickTickProjectId(params.projectId);
    if (!projectId) throw new PluginHttpError("无效的滴答清单项目 ID（projectId）。");
    body.projectId = projectId;
  }

  if (params.dueDate !== undefined && str(params.dueDate)) {
    const parsedDue = parseDueDateInput(str(params.dueDate));
    if (!parsedDue) {
      throw new PluginHttpError(`无效的截止时间「${str(params.dueDate)}」：请使用 YYYY-MM-DD 或 ISO-8601 格式。`);
    }
    body.dueDate = parsedDue;
  }

  if (params.priority !== undefined) {
    body.priority = normalizeTickTickPriority(params.priority);
  }

  const created = await ticktickRequestJson<unknown>("/task", {
    ...options,
    method: "POST",
    body,
  });
  const normalized = normalizeTickTickTasks([created], {
    mode: "all",
    limit: 1,
    now: options.now,
    region: normalizeTickTickRegion(options.region),
    fallbackProjectId: str(body.projectId) || undefined,
  });
  if (!normalized.length) {
    throw new PluginHttpError("滴答清单创建任务成功但返回结构无法解析。");
  }
  return normalized[0];
}

export async function fetchTickTickSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<TickTickFetchOptions, "apiBaseUrl" | "region" | "accessToken"> = {},
): Promise<SourceItem[]> {
  const projectId =
    parseTickTickProjectId(source.config.projectId) ?? parseTickTickProjectId(pluginConfig.defaultProjectId);
  if (!projectId) {
    throw new PluginHttpError("滴答清单来源缺少有效的清单 ID（projectId），请在来源或插件设置中填写。");
  }
  const { tasks } = await fetchTickTickTasks(
    {
      projectId,
      mode: normalizeTickTickMode(source.config.mode),
      minPriority: clampInt(source.config.minPriority, 0, 0, 5),
      query: str(source.config.query) || undefined,
      limit: clampInt(source.config.maxItems, 15, 1, 50),
    },
    {
      ...options,
      apiBaseUrl: str(pluginConfig.apiBaseUrl) || undefined,
      region: normalizeTickTickRegion(pluginConfig.region),
      accessToken: resolveAccessToken(pluginConfig),
    },
  );
  return tasks.map(taskToItem);
}

export async function testTickTickConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<TickTickFetchOptions, "apiBaseUrl" | "region" | "accessToken"> = {},
): Promise<PluginTestResult> {
  const accessToken = resolveAccessToken(context.config);
  if (!accessToken) {
    return { ok: false, message: "尚未配置滴答清单 Access Token：请在插件设置中填入后重试。" };
  }
  try {
    const raw = await ticktickRequestJson<unknown>("/project", {
      ...options,
      apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
      region: normalizeTickTickRegion(context.config.region),
      accessToken,
      method: "GET",
    });
    const projects = normalizeTickTickProjects(raw);
    const names = projects.slice(0, 3).map((p) => p.name).join("、");
    return {
      ok: true,
      message: `滴答清单连接正常（共 ${projects.length} 个清单${names ? `：${names}` : ""}）`,
      detail: { projectCount: projects.length },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatTaskLine(task: TickTickTask): string {
  const badge = task.isOverdue ? "🔴 逾期" : task.isDueToday ? "🟡 今日" : "⚪ 待办";
  const dueText = task.dueDate ? ` · 截止 ${task.dueDate}` : "";
  const tagsText = task.tags.length ? ` · ${task.tags.map((t) => `#${t}`).join(" ")}` : "";
  const head = `- [${badge} · 优先级:${formatTickTickPriority(task.priority)}] ${task.title}${dueText}${tagsText}`;
  const desc = task.content ? `  ${task.content.replace(/\s+/g, " ").slice(0, 160)}` : "";
  return [head, `  ${task.url}`, desc].filter(Boolean).join("\n");
}

function resolveProjectFromContext(
  context: Pick<PluginToolContext, "config" | "store">,
  explicit?: unknown,
): string | undefined {
  const direct = parseTickTickProjectId(explicit);
  if (direct) return direct;
  const fromConfig = parseTickTickProjectId(context.config.defaultProjectId);
  if (fromConfig) return fromConfig;
  for (const source of context.store.listSources()) {
    if (source.type !== "ticktick") continue;
    const fromSource = parseTickTickProjectId(source.config.projectId);
    if (fromSource) return fromSource;
  }
  return undefined;
}

export const ticktickPlugin: PluginManifest = {
  id: "ticktick",
  name: "滴答清单（TickTick）",
  description: "通过滴答清单 / TickTick Open API 追踪清单中的逾期与今日到期任务，并支持对话中快速创建待办。",
  icon: "☑️",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "让助理自动盯紧滴答清单中的高优先级与逾期事项，并在聊天中直接新增任务。",
  setupHint: "在滴答清单 / TickTick 开放平台获取 OAuth Access Token 填入下方，选择国内版或国际版后测试连接。",
  fields: [
    {
      key: "accessToken",
      label: "Access Token",
      type: "password",
      required: true,
      secret: true,
      placeholder: "从滴答清单 / TickTick Open API OAuth 获取",
      hint: "仅保存在本地 config.json，也可通过环境变量 TICKTICK_ACCESS_TOKEN 提供。",
    },
    {
      key: "region",
      label: "服务区域",
      type: "select",
      default: "cn",
      options: [
        { value: "cn", label: "国内版 · 滴答清单 (api.dida365.com)" },
        { value: "global", label: "国际版 · TickTick (api.ticktick.com)" },
      ],
    },
    {
      key: "defaultProjectId",
      label: "默认清单 ID（可选）",
      type: "text",
      placeholder: "例如 inbox12345 或清单链接",
      hint: "轮询和对话查询未指定清单时默认使用此清单 ID。",
    },
    {
      key: "apiBaseUrl",
      label: "自定义 API 地址（可选）",
      type: "url",
      placeholder: DEFAULT_TICKTICK_CN_BASE,
      hint: "留空则按服务区域自动选择。",
    },
  ],
  source: {
    types: ["ticktick"],
    label: "滴答清单（TickTick）",
    description: "定时轮询指定清单中的今日到期、逾期或全部未完成任务。",
    observe: "poll",
    sourceFields: [
      {
        key: "projectId",
        label: "清单 ID（留空使用插件默认清单）",
        type: "text",
        placeholder: "例如 64a1b2c3d4e5f6 或清单链接",
      },
      {
        key: "mode",
        label: "关注范围",
        type: "select",
        default: "due",
        options: [
          { value: "due", label: "今日到期与逾期" },
          { value: "overdue", label: "仅逾期任务" },
          { value: "all", label: "全部未完成" },
        ],
      },
      {
        key: "minPriority",
        label: "最低优先级（0=无, 1=低, 3=中, 5=高）",
        type: "number",
        default: 0,
        min: 0,
        max: 5,
      },
      {
        key: "query",
        label: "关键词过滤（可选）",
        type: "text",
        placeholder: "周报、发版",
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
    fetch: ({ source, config }) => fetchTickTickSourceItems(source, config),
  },
  tools: [
    {
      name: "ticktick_tasks",
      label: "查滴答清单待办",
      description: "List active tasks in a TickTick / Dida365 project with due/overdue/all mode, priority, and keyword filters.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          projectId: { type: "string", description: "Project ID or URL (falls back to plugin defaultProjectId)" },
          mode: { type: "string", enum: ["due", "overdue", "all"], description: "Filter scope (default due)" },
          minPriority: { type: "number", description: "Minimum priority: 0=none, 1=low, 3=medium, 5=high" },
          query: { type: "string", description: "Optional keyword substring filter" },
          limit: { type: "number", description: "Max tasks (1-50, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const explicitProject = str(args.projectId);
        let projectId: string | undefined;
        if (explicitProject) {
          projectId = parseTickTickProjectId(explicitProject);
          if (!projectId) return toolFail("滴答清单项目 ID 格式无效。");
        } else {
          projectId = resolveProjectFromContext(context);
          if (!projectId) return toolFail("请提供 projectId，或在插件设置中配置默认清单 ID。");
        }
        try {
          const { tasks } = await fetchTickTickTasks(
            {
              projectId,
              mode: normalizeTickTickMode(args.mode),
              minPriority: clampInt(args.minPriority, 0, 0, 5),
              query: str(args.query) || undefined,
              limit: clampInt(args.limit, 15, 1, 50),
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              region: normalizeTickTickRegion(context.config.region),
              accessToken: resolveAccessToken(context.config),
            },
          );
          if (!tasks.length) return toolOk("滴答清单当前没有符合条件的未完成任务。");
          return toolOk(`滴答清单待办（共 ${tasks.length} 条）：\n${tasks.map(formatTaskLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "ticktick_add_task",
      label: "新建滴答清单任务",
      description: "Create a new task in TickTick / Dida365 with optional content, projectId, ISO dueDate, and priority (0/1/3/5).",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Task title (required)" },
          content: { type: "string", description: "Optional task details/notes" },
          projectId: { type: "string", description: "Optional target project ID or URL" },
          dueDate: { type: "string", description: "Optional due date in YYYY-MM-DD or ISO-8601 format" },
          priority: { type: "number", description: "Priority: 0=none, 1=low, 3=medium, 5=high" },
        },
        required: ["title"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const explicitProject = str(args.projectId);
        let projectId: string | undefined;
        if (explicitProject) {
          projectId = parseTickTickProjectId(explicitProject);
          if (!projectId) return toolFail("滴答清单项目 ID 格式无效。");
        } else {
          projectId = parseTickTickProjectId(context.config.defaultProjectId);
        }
        try {
          const task = await createTickTickTask(
            {
              title: str(args.title),
              content: str(args.content) || undefined,
              projectId,
              dueDate: str(args.dueDate) || undefined,
              priority: args.priority !== undefined ? clampInt(args.priority, 0, 0, 5) : undefined,
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              region: normalizeTickTickRegion(context.config.region),
              accessToken: resolveAccessToken(context.config),
            },
          );
          return toolOk(`已创建滴答清单任务：\n${formatTaskLine(task)}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【滴答清单（TickTick）插件】\n" +
    "- 优先突出已逾期和高优先级（高/中）任务，清晰标注截止日期与清单归属。\n" +
    "- 仅在用户明确要求新增待办时调用 ticktick_add_task，不要在后台轮询中重复创建任务。",
  chatHint: "可查询滴答清单 / TickTick 逾期与到期任务，并在对话中新建任务。",
  test: (context) => testTickTickConnection(context),
};
