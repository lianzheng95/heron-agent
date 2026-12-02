import type { Source, SourceItem } from "../../types.js";
import {
  PluginHttpError,
  asRecord,
  clampInt,
  normalizeBaseUrl,
  pluginRequestJson,
  str,
  toolFail,
  toolOk,
} from "../http-kit.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";

export const DEFAULT_JIRA_JQL = "assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC";

export interface JiraFetchOptions {
  siteUrl?: string;
  email?: string;
  apiToken?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface JiraIssue {
  key: string;
  summary: string;
  status: string;
  priority?: string;
  assignee?: string;
  issuetype?: string;
  updated?: string;
  created?: string;
  description: string;
  labels: string[];
  url: string;
}

export interface JiraComment {
  author?: string;
  created?: string;
  body: string;
}

export interface JiraIssueDetail extends JiraIssue {
  comments: JiraComment[];
}

/** Validate a Jira issue key (`/^[A-Z][A-Z0-9_]+-\d+$/i`) and normalize to uppercase. */
export function parseJiraIssueKey(raw: unknown): string | undefined {
  const text = str(raw);
  if (!/^[A-Z][A-Z0-9_]+-\d+$/i.test(text)) return undefined;
  return text.toUpperCase();
}

/** Validate and normalize a Jira site base URL (`https://your-org.atlassian.net`). */
export function normalizeJiraSiteUrl(raw: unknown): string | undefined {
  const text = str(raw).replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(text)) return undefined;
  try {
    const parsed = new URL(text);
    if (!parsed.hostname) return undefined;
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

/**
 * Recursively extract plain text from Atlassian Document Format (ADF) JSON
 * or fall back cleanly to plain string descriptions (Jira Server / DC).
 */
export function extractAdfText(doc: unknown, maxLen = 2_000): string {
  if (typeof doc === "string") {
    return doc.replace(/\r\n/g, "\n").trim().slice(0, maxLen);
  }
  const chunks: string[] = [];
  const walk = (node: unknown, depth = 0): void => {
    if (depth > 32 || node === null || node === undefined) return;
    if (typeof node === "string") {
      chunks.push(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const child of node) walk(child, depth + 1);
      return;
    }
    const rec = asRecord(node);
    if (!rec) return;
    const type = str(rec.type);
    if (type === "text") {
      if (typeof rec.text === "string") chunks.push(rec.text);
      return;
    }
    if (type === "hardBreak") {
      chunks.push("\n");
      return;
    }
    if (type === "mention" || type === "emoji") {
      const attrs = asRecord(rec.attrs);
      const label = str(attrs?.text) || str(attrs?.shortName);
      if (label) chunks.push(label);
      return;
    }
    if (type === "inlineCard") {
      const attrs = asRecord(rec.attrs);
      const url = str(attrs?.url);
      if (url) chunks.push(url);
      return;
    }

    const isBlock =
      type === "paragraph" ||
      type === "heading" ||
      type === "listItem" ||
      type === "blockquote" ||
      type === "codeBlock" ||
      type === "tableRow";

    if (Array.isArray(rec.content)) {
      for (const child of rec.content) walk(child, depth + 1);
    }
    if (isBlock) {
      chunks.push("\n");
    }
  };

  walk(doc);
  return chunks
    .join("")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxLen);
}

function resolveApiToken(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate = str(explicit) || str(config.apiToken) || str(process.env.JIRA_API_TOKEN);
  return candidate || undefined;
}

function buildJiraAuthHeader(email: string | undefined, apiToken: string): string {
  const cleanEmail = str(email);
  if (cleanEmail) {
    return `Basic ${Buffer.from(`${cleanEmail}:${apiToken}`).toString("base64")}`;
  }
  return `Bearer ${apiToken}`;
}

function normalizeIso(raw: unknown): string | undefined {
  const text = str(raw);
  if (!text) return undefined;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

export async function jiraRequestJson<T>(
  endpointPath: string,
  options: JiraFetchOptions = {},
): Promise<T> {
  const siteUrl = normalizeJiraSiteUrl(options.siteUrl);
  if (!siteUrl) {
    throw new PluginHttpError("尚未配置有效的 Jira 站点地址（例如 https://your-org.atlassian.net）。");
  }
  const apiToken = str(options.apiToken);
  if (!apiToken) {
    throw new PluginHttpError("尚未配置 Jira API Token / PAT：请在「插件 → Jira 工单追踪」填入凭据。");
  }
  const base = normalizeBaseUrl(siteUrl, siteUrl);
  const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;
  return pluginRequestJson<T>(url, {
    headers: {
      authorization: buildJiraAuthHeader(options.email, apiToken),
    },
    providerLabel: "Jira",
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
}

function normalizeOneJiraIssue(entry: unknown, siteUrl: string): JiraIssue | undefined {
  const rec = asRecord(entry);
  if (!rec) return undefined;
  const key = parseJiraIssueKey(rec.key);
  if (!key) return undefined;
  const fields = asRecord(rec.fields) ?? {};
  const statusObj = asRecord(fields.status);
  const priorityObj = asRecord(fields.priority);
  const assigneeObj = asRecord(fields.assignee);
  const typeObj = asRecord(fields.issuetype);
  const labels = Array.isArray(fields.labels) ? fields.labels.map((l) => str(l)).filter(Boolean) : [];

  return {
    key,
    summary: str(fields.summary) || key,
    status: str(statusObj?.name) || "Unknown",
    priority: str(priorityObj?.name) || undefined,
    assignee: str(assigneeObj?.displayName) || str(assigneeObj?.name) || undefined,
    issuetype: str(typeObj?.name) || undefined,
    updated: normalizeIso(fields.updated),
    created: normalizeIso(fields.created),
    description: extractAdfText(fields.description, 2_500),
    labels,
    url: `${siteUrl}/browse/${encodeURIComponent(key)}`,
  };
}

export function normalizeJiraSearchIssues(raw: unknown, siteUrl: string, limit = 15): JiraIssue[] {
  const root = asRecord(raw);
  const rows = Array.isArray(root?.issues) ? root.issues : Array.isArray(raw) ? raw : [];
  const cap = clampInt(limit, 15, 1, 50);
  const out: JiraIssue[] = [];
  const seen = new Set<string>();
  for (const entry of rows) {
    const issue = normalizeOneJiraIssue(entry, siteUrl);
    if (!issue || seen.has(issue.key)) continue;
    seen.add(issue.key);
    out.push(issue);
    if (out.length >= cap) break;
  }
  return out;
}

export async function searchJiraIssues(
  params: { jql?: string; maxResults?: number } = {},
  options: JiraFetchOptions = {},
): Promise<JiraIssue[]> {
  const siteUrl = normalizeJiraSiteUrl(options.siteUrl);
  if (!siteUrl) {
    throw new PluginHttpError("尚未配置有效的 Jira 站点地址（例如 https://your-org.atlassian.net）。");
  }
  const jql = str(params.jql) || DEFAULT_JIRA_JQL;
  const maxResults = clampInt(params.maxResults, 15, 1, 50);
  const qs = new URLSearchParams({
    jql,
    maxResults: String(maxResults),
    fields: "summary,status,priority,assignee,issuetype,updated,created,description,labels",
  });
  const raw = await jiraRequestJson<unknown>(`/rest/api/3/search?${qs.toString()}`, { ...options, siteUrl });
  return normalizeJiraSearchIssues(raw, siteUrl, maxResults);
}

export async function fetchJiraIssue(
  keyRaw: unknown,
  options: JiraFetchOptions = {},
): Promise<JiraIssueDetail> {
  const key = parseJiraIssueKey(keyRaw);
  if (!key) {
    throw new PluginHttpError("Jira 工单编号格式无效：请使用如 PROJ-42 的工单 Key。");
  }
  const siteUrl = normalizeJiraSiteUrl(options.siteUrl);
  if (!siteUrl) {
    throw new PluginHttpError("尚未配置有效的 Jira 站点地址（例如 https://your-org.atlassian.net）。");
  }
  const raw = await jiraRequestJson<unknown>(`/rest/api/3/issue/${encodeURIComponent(key)}`, { ...options, siteUrl });
  const baseIssue = normalizeOneJiraIssue(raw, siteUrl);
  if (!baseIssue) {
    throw new PluginHttpError(`Jira 返回的工单 ${key} 数据格式无法解析。`);
  }

  const fields = asRecord(asRecord(raw)?.fields);
  const commentWrap = asRecord(fields?.comment);
  const rawComments = Array.isArray(commentWrap?.comments) ? commentWrap.comments : [];
  const comments: JiraComment[] = [];
  for (const c of rawComments.slice(-5)) {
    const cr = asRecord(c);
    if (!cr) continue;
    const body = extractAdfText(cr.body, 800);
    if (!body) continue;
    comments.push({
      author: str(asRecord(cr.author)?.displayName) || str(asRecord(cr.author)?.name) || undefined,
      created: normalizeIso(cr.created),
      body,
    });
  }

  return { ...baseIssue, comments };
}

function jiraIssueToSourceItem(issue: JiraIssue): SourceItem {
  const meta = [
    `状态: ${issue.status}`,
    issue.issuetype ? `类型: ${issue.issuetype}` : "",
    issue.priority ? `优先级: ${issue.priority}` : "",
    issue.assignee ? `经办人: ${issue.assignee}` : "",
    issue.labels.length ? `标签: ${issue.labels.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    externalId: `jira:${issue.key}:${issue.updated ?? "unknown"}`,
    title: `[${issue.key} · ${issue.status}] ${issue.summary}`.slice(0, 200),
    url: issue.url,
    abstract: [meta, issue.description].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
    publishedAt: issue.updated ?? issue.created,
  };
}

export async function fetchJiraSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<JiraFetchOptions, "siteUrl" | "email" | "apiToken"> = {},
): Promise<SourceItem[]> {
  const jql = str(source.config.jql) || str(pluginConfig.defaultJql) || DEFAULT_JIRA_JQL;
  const maxResults = clampInt(source.config.maxItems, 15, 1, 50);
  const issues = await searchJiraIssues(
    { jql, maxResults },
    {
      ...options,
      siteUrl: str(pluginConfig.siteUrl) || undefined,
      email: str(pluginConfig.email) || undefined,
      apiToken: resolveApiToken(pluginConfig),
    },
  );
  return issues.map(jiraIssueToSourceItem);
}

export async function testJiraConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<JiraFetchOptions, "siteUrl" | "email" | "apiToken"> = {},
): Promise<PluginTestResult> {
  const siteUrl = normalizeJiraSiteUrl(context.config.siteUrl);
  if (!siteUrl) {
    return { ok: false, message: "尚未配置有效的 Jira 站点地址（例如 https://your-org.atlassian.net）。" };
  }
  const apiToken = resolveApiToken(context.config);
  if (!apiToken) {
    return { ok: false, message: "尚未配置 Jira API Token / PAT：请在插件设置中填入后重试。" };
  }
  try {
    const data = await jiraRequestJson<Record<string, unknown>>("/rest/api/3/myself", {
      ...options,
      siteUrl,
      email: str(context.config.email) || undefined,
      apiToken,
    });
    const displayName = str(data?.displayName) || str(data?.name) || str(data?.emailAddress) || "已认证用户";
    return {
      ok: true,
      message: `Jira 连接正常（当前账号：${displayName}）`,
      detail: { displayName, siteUrl },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatJiraLine(issue: JiraIssue): string {
  const prio = issue.priority ? ` · ${issue.priority}` : "";
  const assignee = issue.assignee ? ` · ${issue.assignee}` : "";
  const updated = issue.updated ? ` · 更新 ${issue.updated.slice(0, 10)}` : "";
  return `- ${issue.key} [${issue.status}] ${issue.summary}${prio}${assignee}${updated}\n  ${issue.url}`;
}

export const jiraPlugin: PluginManifest = {
  id: "jira",
  name: "Jira 工单追踪",
  description: "接入 Atlassian Cloud 或自建 Jira（Server/DC），按 JQL 追踪指派给你的工单状态变更并支持查询单条工单详情。",
  icon: "🎯",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "及时跟进高优缺陷与迭代任务状态变化，在对话里直接按 JQL 检索或查单号详情。",
  setupHint: "Atlassian Cloud 请填写站点 URL、账号邮箱与 API Token；自建 Server/DC 使用 PAT 时邮箱可留空。",
  fields: [
    {
      key: "siteUrl",
      label: "Jira 站点地址",
      type: "url",
      required: true,
      placeholder: "https://your-org.atlassian.net",
      hint: "Atlassian Cloud 或自建 Jira 根地址，不含 /rest 路径。",
    },
    {
      key: "email",
      label: "账号邮箱（Cloud 必填，PAT 可留空）",
      type: "text",
      placeholder: "you@company.com",
      hint: "Atlassian Cloud 填账号邮箱；自建 Server/DC 使用 PAT 可留空。",
    },
    {
      key: "apiToken",
      label: "API Token / PAT",
      type: "password",
      required: true,
      secret: true,
      placeholder: "ATATT3x... 或个人访问令牌",
      hint: "仅保存在本地 config.json，不返回前端（也可通过环境变量 JIRA_API_TOKEN 提供）。",
    },
    {
      key: "defaultJql",
      label: "默认 JQL 查询（可选）",
      type: "text",
      default: DEFAULT_JIRA_JQL,
      placeholder: DEFAULT_JIRA_JQL,
    },
  ],
  source: {
    types: ["jira"],
    label: "Jira JQL 工单监控",
    description: "按 JQL 条件定时轮询 Jira 工单及更新动态。",
    observe: "poll",
    sourceFields: [
      {
        key: "jql",
        label: "JQL 筛选表达式（可选）",
        type: "text",
        placeholder: "留空使用插件默认 JQL（例如 project = PROJ AND status != Done）",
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
    fetch: ({ source, config }) => fetchJiraSourceItems(source, config),
  },
  tools: [
    {
      name: "jira_search",
      label: "按 JQL 查 Jira 工单",
      description: "Search Jira issues using a JQL expression (defaults to plugin defaultJql).",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          jql: { type: "string", description: "JQL query expression (optional, defaults to configured defaultJql)" },
          maxResults: { type: "number", description: "Max issues to return (1-50, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const jql = str(args.jql) || str(context.config.defaultJql) || DEFAULT_JIRA_JQL;
        const maxResults = clampInt(args.maxResults, 15, 1, 50);
        try {
          const issues = await searchJiraIssues(
            { jql, maxResults },
            {
              siteUrl: str(context.config.siteUrl) || undefined,
              email: str(context.config.email) || undefined,
              apiToken: resolveApiToken(context.config),
            },
          );
          if (!issues.length) return toolOk(`JQL 查询暂无匹配工单：${jql}`);
          return toolOk(`Jira 查询到 ${issues.length} 条工单：\n${issues.map(formatJiraLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "jira_issue",
      label: "查单条 Jira 工单详情",
      description: "Fetch full details and recent comments for a single Jira issue by key (e.g. PROJ-42).",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          key: { type: "string", description: "Jira issue key (e.g. PROJ-42)" },
        },
        required: ["key"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const detail = await fetchJiraIssue(args.key, {
            siteUrl: str(context.config.siteUrl) || undefined,
            email: str(context.config.email) || undefined,
            apiToken: resolveApiToken(context.config),
          });
          const lines = [
            `工单: ${detail.key} — ${detail.summary}`,
            `状态: ${detail.status}${detail.issuetype ? ` · 类型: ${detail.issuetype}` : ""}${detail.priority ? ` · 优先级: ${detail.priority}` : ""}`,
            detail.assignee ? `经办人: ${detail.assignee}` : "",
            detail.labels.length ? `标签: ${detail.labels.join(", ")}` : "",
            detail.updated ? `最近更新: ${detail.updated}` : "",
            `链接: ${detail.url}`,
            detail.description ? `\n描述:\n${detail.description}` : "",
          ].filter(Boolean);

          if (detail.comments.length) {
            lines.push(
              "\n近期评论:",
              ...detail.comments.map(
                (c) => `- ${c.author ?? "未知"}${c.created ? ` (${c.created.slice(0, 10)})` : ""}: ${c.body}`,
              ),
            );
          }
          return toolOk(lines.join("\n"));
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【Jira 工单追踪插件】\n" +
    "- 汇报工单进展时明确标注工单号（如 PROJ-42）、当前状态、优先级、经办人与浏览链接。\n" +
    "- 可调用 jira_search / jira_issue 查询最新工单信息，禁止编造工单编号或流转状态。",
  chatHint: "可按 JQL 检索 Jira 工单并查看指定工单（如 PROJ-42）的详细描述与评论。",
  test: (context) => testJiraConnection(context),
};
