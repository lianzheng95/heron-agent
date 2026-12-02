import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import {
  PluginHttpError,
  asRecord,
  clampInt,
  normalizeBaseUrl,
  pluginRequestJson,
  safeHttpUrl,
  str,
  toolFail,
  toolOk,
} from "../http-kit.js";

export const DEFAULT_LINEAR_API_URL = "https://api.linear.app/graphql";

export type LinearMode = "assigned" | "team" | "all";
export type LinearPriority = 0 | 1 | 2 | 3 | 4;

export interface LinearFetchOptions {
  apiBaseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface LinearIssue {
  id: string;
  identifier: string;
  title: string;
  description: string;
  priority: LinearPriority;
  stateName?: string;
  assigneeName?: string;
  teamKey?: string;
  dueDate?: string;
  updatedAt?: string;
  url: string;
}

export function normalizeLinearMode(raw: unknown): LinearMode {
  const value = str(raw).toLowerCase();
  if (value === "assigned" || value === "team" || value === "all") return value;
  return "assigned";
}

/** Linear priority: 0=No priority, 1=Urgent, 2=High, 3=Medium, 4=Low. */
export function normalizeLinearPriority(raw: unknown): LinearPriority {
  return clampInt(raw, 0, 0, 4) as LinearPriority;
}

export function formatLinearPriority(priority: LinearPriority): string {
  if (priority === 1) return "Urgent";
  if (priority === 2) return "High";
  if (priority === 3) return "Medium";
  if (priority === 4) return "Low";
  return "None";
}

export function parseLinearTeamKey(raw: unknown): string | undefined {
  const text = str(raw).toUpperCase();
  if (!text) return undefined;
  if (!/^[A-Z0-9_-]{1,24}$/.test(text)) return undefined;
  return text;
}

export function parseLinearTeamId(raw: unknown): string | undefined {
  const text = str(raw);
  if (!text) return undefined;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(text)) return undefined;
  return text;
}

function resolveApiKey(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate = str(explicit) || str(config.apiKey) || str(process.env.LINEAR_API_KEY);
  return candidate || undefined;
}

/**
 * GraphQL POST helper for Linear API.
 * Uses raw `Authorization: <apiKey>` (Linear personal API keys omit `Bearer`),
 * and translates `{ errors: [...] }` GraphQL payloads into `PluginHttpError`.
 */
export async function linearGraphqlRequest<T>(
  query: string,
  variables: Record<string, unknown> = {},
  options: LinearFetchOptions = {},
): Promise<T> {
  const apiKey = str(options.apiKey);
  if (!apiKey) {
    throw new PluginHttpError("尚未配置 Linear API Key：请在「插件 → Linear 项目追踪」填入个人 API Key。");
  }
  const url = normalizeBaseUrl(options.apiBaseUrl, DEFAULT_LINEAR_API_URL);
  const isMutation = /^\s*mutation\b/i.test(query);
  const raw = await pluginRequestJson<unknown>(url, {
    method: "POST",
    headers: {
      authorization: apiKey,
      "content-type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
    timeoutMs: options.timeoutMs,
    // Never auto-retry non-idempotent GraphQL mutations (e.g. issueCreate) to avoid duplicate issues.
    maxRetries: isMutation ? 0 : undefined,
    providerLabel: "Linear",
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });

  const payload = asRecord(raw);
  if (!payload) {
    throw new PluginHttpError("Linear 返回了无效的 GraphQL 响应结构。");
  }
  if (Array.isArray(payload.errors) && payload.errors.length > 0) {
    const messages = payload.errors
      .map((err) => {
        const rec = asRecord(err);
        return str(rec?.message) || "GraphQL error";
      })
      .filter(Boolean);
    throw new PluginHttpError(`Linear GraphQL 请求失败：${messages.join("；")}`);
  }
  if (payload.data === undefined || payload.data === null) {
    throw new PluginHttpError("Linear GraphQL 响应缺少 data 字段。");
  }
  return payload.data as T;
}

const VIEWER_QUERY = `
query Viewer {
  viewer {
    id
    name
    email
  }
}`;

const ISSUE_FIELDS = `
  id
  identifier
  title
  description
  priority
  dueDate
  updatedAt
  url
  state { name }
  assignee { name }
  team { key }
`;

const ASSIGNED_ISSUES_QUERY = `
query AssignedIssues($first: Int!) {
  viewer {
    assignedIssues(first: $first, orderBy: updatedAt) {
      nodes { ${ISSUE_FIELDS} }
    }
  }
}`;

const TEAM_ISSUES_QUERY = `
query TeamIssues($teamKey: String!, $first: Int!) {
  issues(first: $first, orderBy: updatedAt, filter: { team: { key: { eq: $teamKey } } }) {
    nodes { ${ISSUE_FIELDS} }
  }
}`;

const ALL_ISSUES_QUERY = `
query AllIssues($first: Int!) {
  issues(first: $first, orderBy: updatedAt) {
    nodes { ${ISSUE_FIELDS} }
  }
}`;

const ISSUE_CREATE_MUTATION = `
mutation IssueCreate($input: IssueCreateInput!) {
  issueCreate(input: $input) {
    success
    issue { ${ISSUE_FIELDS} }
  }
}`;

export function normalizeLinearIssues(
  raw: unknown,
  options: { query?: string; limit?: number } = {},
): LinearIssue[] {
  let nodes: unknown[];
  if (Array.isArray(raw)) {
    nodes = raw;
  } else {
    const obj = asRecord(raw);
    const viewer = asRecord(obj?.viewer);
    const assigned = asRecord(viewer?.assignedIssues);
    const issues = asRecord(obj?.issues);
    if (Array.isArray(assigned?.nodes)) {
      nodes = assigned.nodes;
    } else if (Array.isArray(issues?.nodes)) {
      nodes = issues.nodes;
    } else if (Array.isArray(obj?.nodes)) {
      nodes = obj.nodes;
    } else {
      nodes = [];
    }
  }

  const query = str(options.query).toLowerCase();
  const limit = clampInt(options.limit, 15, 1, 50);
  const out: LinearIssue[] = [];
  const seen = new Set<string>();

  for (const entry of nodes) {
    const item = asRecord(entry);
    if (!item) continue;
    const identifier = str(item.identifier);
    const id = str(item.id) || identifier;
    const title = str(item.title);
    if (!identifier || !title || seen.has(identifier)) continue;

    const description = str(item.description).replace(/\r\n/g, "\n").slice(0, 2_000);
    const state = asRecord(item.state);
    const assignee = asRecord(item.assignee);
    const team = asRecord(item.team);
    const stateName = str(state?.name) || undefined;
    const assigneeName = str(assignee?.name) || undefined;
    const teamKey = str(team?.key) || undefined;
    const dueDate = str(item.dueDate) || undefined;
    const updatedRaw = str(item.updatedAt);
    const updatedAt =
      updatedRaw && Number.isFinite(Date.parse(updatedRaw)) ? new Date(updatedRaw).toISOString() : undefined;
    const priority = normalizeLinearPriority(item.priority);

    if (query) {
      const haystack = `${identifier}\n${title}\n${description}\n${stateName ?? ""}\n${assigneeName ?? ""}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }

    const url = safeHttpUrl(item.url, `https://linear.app/issue/${encodeURIComponent(identifier)}`);

    seen.add(identifier);
    out.push({
      id,
      identifier,
      title,
      description,
      priority,
      stateName,
      assigneeName,
      teamKey,
      dueDate,
      updatedAt,
      url,
    });
  }

  out.sort((a, b) => {
    const am = a.updatedAt ? Date.parse(a.updatedAt) : 0;
    const bm = b.updatedAt ? Date.parse(b.updatedAt) : 0;
    if (bm !== am) return bm - am;
    return a.identifier.localeCompare(b.identifier);
  });

  return out.slice(0, limit);
}

function issueToItem(issue: LinearIssue): SourceItem {
  const priorityTag = issue.priority === 1 || issue.priority === 2 ? `[${formatLinearPriority(issue.priority)}]` : "";
  const stateTag = issue.stateName ? `[${issue.stateName}]` : "";
  const prefix = [priorityTag, stateTag].filter(Boolean).join(" ");
  const meta = [
    `编号: ${issue.identifier}`,
    `优先级: ${formatLinearPriority(issue.priority)}`,
    issue.stateName ? `状态: ${issue.stateName}` : "",
    issue.assigneeName ? `负责人: ${issue.assigneeName}` : "",
    issue.dueDate ? `截止: ${issue.dueDate}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    externalId: `linear:${issue.identifier}:${issue.updatedAt || "unknown"}`,
    title: `${prefix ? `${prefix} ` : ""}${issue.identifier} ${issue.title}`.slice(0, 200),
    url: issue.url,
    abstract: [meta, issue.description].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
    publishedAt: issue.updatedAt,
  };
}

export async function fetchLinearIssues(
  params: {
    mode?: LinearMode;
    teamKey?: string;
    query?: string;
    limit?: number;
  } = {},
  options: LinearFetchOptions = {},
): Promise<{ mode: LinearMode; issues: LinearIssue[] }> {
  const mode = normalizeLinearMode(params.mode);
  const limit = clampInt(params.limit, 15, 1, 50);

  let data: unknown;
  if (mode === "team") {
    const teamKey = parseLinearTeamKey(params.teamKey);
    if (!teamKey) {
      throw new PluginHttpError("团队模式需要提供有效的 Linear teamKey（例如 ENG）。");
    }
    data = await linearGraphqlRequest<unknown>(TEAM_ISSUES_QUERY, { teamKey, first: limit }, options);
  } else if (mode === "all") {
    data = await linearGraphqlRequest<unknown>(ALL_ISSUES_QUERY, { first: limit }, options);
  } else {
    data = await linearGraphqlRequest<unknown>(ASSIGNED_ISSUES_QUERY, { first: limit }, options);
  }

  return {
    mode,
    issues: normalizeLinearIssues(data, { query: params.query, limit }),
  };
}

export async function createLinearIssue(
  params: {
    teamId: string;
    title: string;
    description?: string;
    priority?: number;
  },
  options: LinearFetchOptions = {},
): Promise<LinearIssue> {
  const teamId = parseLinearTeamId(params.teamId);
  if (!teamId) {
    throw new PluginHttpError("创建 Linear Issue 需要提供有效的 teamId（或在插件设置中配置默认 teamId）。");
  }
  const title = str(params.title);
  if (!title) {
    throw new PluginHttpError("创建 Linear Issue 需要提供非空标题 title。");
  }

  const input: Record<string, unknown> = {
    teamId,
    title: title.slice(0, 500),
  };
  const description = str(params.description);
  if (description) input.description = description.slice(0, 8_000);
  if (params.priority !== undefined) {
    input.priority = normalizeLinearPriority(params.priority);
  }

  const data = await linearGraphqlRequest<Record<string, unknown>>(ISSUE_CREATE_MUTATION, { input }, options);
  const created = asRecord(data.issueCreate);
  if (!created?.success || !created.issue) {
    throw new PluginHttpError("Linear 创建 Issue 失败：服务端未返回成功结果。");
  }
  const normalized = normalizeLinearIssues([created.issue], { limit: 1 });
  if (!normalized.length) {
    throw new PluginHttpError("Linear 创建 Issue 成功但返回结构无法解析。");
  }
  return normalized[0];
}

export async function fetchLinearSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<LinearFetchOptions, "apiBaseUrl" | "apiKey"> = {},
): Promise<SourceItem[]> {
  const { issues } = await fetchLinearIssues(
    {
      mode: normalizeLinearMode(source.config.mode),
      teamKey: str(source.config.teamKey) || undefined,
      query: str(source.config.query) || undefined,
      limit: clampInt(source.config.maxItems, 15, 1, 50),
    },
    {
      ...options,
      apiBaseUrl: str(pluginConfig.apiBaseUrl) || undefined,
      apiKey: resolveApiKey(pluginConfig),
    },
  );
  return issues.map(issueToItem);
}

export async function testLinearConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<LinearFetchOptions, "apiBaseUrl" | "apiKey"> = {},
): Promise<PluginTestResult> {
  const apiKey = resolveApiKey(context.config);
  if (!apiKey) {
    return { ok: false, message: "尚未配置 Linear API Key：请在插件设置中填入后重试。" };
  }
  try {
    const data = await linearGraphqlRequest<Record<string, unknown>>(
      VIEWER_QUERY,
      {},
      {
        ...options,
        apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
        apiKey,
      },
    );
    const viewer = asRecord(data.viewer);
    const name = str(viewer?.name);
    const email = str(viewer?.email);
    const display = name && email ? `${name} (${email})` : name || email || "已认证用户";
    return {
      ok: true,
      message: `Linear 连接正常（当前账号：${display}）`,
      detail: { id: str(viewer?.id) || undefined, name: name || undefined, email: email || undefined },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatIssueLine(issue: LinearIssue): string {
  const tags = [
    issue.stateName || "",
    `P:${formatLinearPriority(issue.priority)}`,
    issue.assigneeName ? `@${issue.assigneeName}` : "",
    issue.dueDate ? `截止 ${issue.dueDate}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const desc = issue.description ? `  ${issue.description.replace(/\s+/g, " ").slice(0, 160)}` : "";
  return [`- [${issue.identifier}] ${issue.title} (${tags})`, `  ${issue.url}`, desc].filter(Boolean).join("\n");
}

export const linearPlugin: PluginManifest = {
  id: "linear",
  name: "Linear 项目追踪",
  description: "通过 Linear GraphQL API 跟踪指派给我的、指定团队或工作区的 Issue 动态，并支持快速创建 Issue。",
  icon: "📐",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "让助理实时跟踪 Linear 高优先级任务与研发进度变更，并在对话中随手建单。",
  setupHint: "在 Linear「Settings → Security & access → Personal API keys」生成 API Key 填入下方，点击测试连接即可启用。",
  fields: [
    {
      key: "apiKey",
      label: "Linear API Key",
      type: "password",
      required: true,
      secret: true,
      placeholder: "lin_api_...",
      hint: "仅保存在本地 config.json，也可通过环境变量 LINEAR_API_KEY 提供。",
    },
    {
      key: "defaultTeamId",
      label: "默认团队 ID（可选）",
      type: "text",
      placeholder: "创建 Issue 时的默认 Linear Team UUID",
      hint: "调用 linear_create_issue 未指定 teamId 时使用此默认值。",
    },
    {
      key: "apiBaseUrl",
      label: "GraphQL API 地址（可选）",
      type: "url",
      default: DEFAULT_LINEAR_API_URL,
      placeholder: DEFAULT_LINEAR_API_URL,
      hint: "默认 https://api.linear.app/graphql。",
    },
  ],
  source: {
    types: ["linear"],
    label: "Linear 项目追踪",
    description: "定时轮询指派给我的、指定团队或工作区最新更新的 Linear Issue。",
    observe: "poll",
    sourceFields: [
      {
        key: "mode",
        label: "跟踪范围",
        type: "select",
        default: "assigned",
        options: [
          { value: "assigned", label: "指派给我的 Issue" },
          { value: "team", label: "指定团队 Issue" },
          { value: "all", label: "工作区近期动态" },
        ],
      },
      {
        key: "teamKey",
        label: "团队标识（team 模式，如 ENG）",
        type: "text",
        placeholder: "ENG",
      },
      {
        key: "query",
        label: "关键词过滤（可选）",
        type: "text",
        placeholder: "bug、release",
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
    fetch: ({ source, config }) => fetchLinearSourceItems(source, config),
  },
  tools: [
    {
      name: "linear_issues",
      label: "查 Linear Issue",
      description: "Query Linear issues (assigned to viewer, specific team by teamKey, or workspace recent).",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["assigned", "team", "all"], description: "Query scope (default assigned)" },
          teamKey: { type: "string", description: "Team key like ENG (required when mode=team)" },
          query: { type: "string", description: "Optional keyword substring filter" },
          limit: { type: "number", description: "Max issues (1-50, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const explicitTeamKey = str(args.teamKey);
        const mode: LinearMode = str(args.mode)
          ? normalizeLinearMode(args.mode)
          : explicitTeamKey
            ? "team"
            : "assigned";
        try {
          const { issues } = await fetchLinearIssues(
            {
              mode,
              teamKey: explicitTeamKey || undefined,
              query: str(args.query) || undefined,
              limit: clampInt(args.limit, 15, 1, 50),
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              apiKey: resolveApiKey(context.config),
            },
          );
          if (!issues.length) return toolOk("Linear 当前没有符合条件的 Issue。");
          return toolOk(`Linear Issue（共 ${issues.length} 条）：\n${issues.map(formatIssueLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "linear_create_issue",
      label: "新建 Linear Issue",
      description: "Create a new Linear issue using issueCreate mutation (teamId, title, optional description and priority 0-4 where 1=Urgent).",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          teamId: { type: "string", description: "Target Linear team ID (falls back to plugin defaultTeamId)" },
          title: { type: "string", description: "Issue title (required)" },
          description: { type: "string", description: "Optional Markdown description" },
          priority: { type: "number", description: "Priority 0=None, 1=Urgent, 2=High, 3=Medium, 4=Low" },
        },
        required: ["title"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const teamId = str(args.teamId) || str(context.config.defaultTeamId);
        try {
          const issue = await createLinearIssue(
            {
              teamId,
              title: str(args.title),
              description: str(args.description) || undefined,
              priority: args.priority !== undefined ? clampInt(args.priority, 0, 0, 4) : undefined,
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              apiKey: resolveApiKey(context.config),
            },
          );
          return toolOk(`已创建 Linear Issue：\n${formatIssueLine(issue)}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【Linear 项目追踪插件】\n" +
    "- 汇总 Issue 时请保留编号（如 ENG-123）、优先级（Urgent/High）与当前状态，优先提醒阻塞与高优事项。\n" +
    "- 仅在用户明确要求新建 Issue 时调用 linear_create_issue。",
  chatHint: "可查询 Linear 指派/团队 Issue 动态，并支持在对话中新建 Issue。",
  test: (context) => testLinearConnection(context),
};
