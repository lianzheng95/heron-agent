import type { Source, SourceItem } from "../../types.js";
import {
  PluginHttpError,
  asRecord,
  clampInt,
  finiteNum,
  normalizeBaseUrl,
  pluginRequestJson,
  safeHttpUrl,
  str,
  toolFail,
  toolOk,
} from "../http-kit.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";

export const DEFAULT_SENTRY_API_BASE = "https://sentry.io/api/0";

export type SentryLevelFilter = "all" | "fatal" | "error" | "warning";

export interface SentryFetchOptions {
  apiBaseUrl?: string;
  authToken?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface SentryIssue {
  id: string;
  shortId: string;
  title: string;
  culprit: string;
  level: string;
  status: string;
  count: number;
  userCount: number;
  permalink: string;
  firstSeen?: string;
  lastSeen?: string;
}

export interface SentryEventSummary {
  eventId?: string;
  message?: string;
  release?: string;
  environment?: string;
  dateCreated?: string;
  tags: Array<{ key: string; value: string }>;
}

export interface SentryIssueDetail {
  issue: SentryIssue;
  latestEvent?: SentryEventSummary;
}

/** Validate a Sentry organization or project slug (`/^[A-Za-z0-9._-]{1,80}$/`), rejecting traversal. */
export function parseSentrySlug(raw: unknown): string | undefined {
  const text = str(raw);
  if (!text || text === "." || text === ".." || text.includes("..")) return undefined;
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(text)) return undefined;
  return text;
}

/** Validate a numeric Sentry issue ID. */
export function parseSentryIssueId(raw: unknown): string | undefined {
  const text = str(raw);
  if (!/^\d{1,24}$/.test(text)) return undefined;
  return text;
}

export function normalizeSentryLevel(raw: unknown): SentryLevelFilter {
  const value = str(raw).toLowerCase();
  if (value === "fatal" || value === "error" || value === "warning" || value === "all") return value;
  return "all";
}

function resolveAuthToken(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate = str(explicit) || str(config.authToken) || str(process.env.SENTRY_AUTH_TOKEN);
  return candidate || undefined;
}

function resolveOrganization(config: Record<string, unknown>, explicit?: unknown): string | undefined {
  return parseSentrySlug(explicit) ?? parseSentrySlug(config.organization);
}

function resolveProject(
  context: Pick<PluginToolContext, "config" | "store">,
  explicit?: unknown,
): string | undefined {
  const direct = parseSentrySlug(explicit);
  if (direct) return direct;
  const fromConfig = parseSentrySlug(context.config.defaultProject);
  if (fromConfig) return fromConfig;
  for (const source of context.store.listSources()) {
    if (source.type !== "sentry") continue;
    const fromSource = parseSentrySlug(source.config.project);
    if (fromSource) return fromSource;
  }
  return undefined;
}

function normalizeIso(raw: unknown): string | undefined {
  const text = str(raw);
  if (!text) return undefined;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

export async function sentryRequestJson<T>(
  endpointPath: string,
  options: SentryFetchOptions = {},
): Promise<T> {
  const authToken = str(options.authToken);
  if (!authToken) {
    throw new PluginHttpError("尚未配置 Sentry Auth Token：请在「插件 → Sentry 线上异常」填入 Token。");
  }
  const base = normalizeBaseUrl(options.apiBaseUrl, DEFAULT_SENTRY_API_BASE);
  const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;
  return pluginRequestJson<T>(url, {
    headers: { authorization: `Bearer ${authToken}` },
    providerLabel: "Sentry",
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
}

function normalizeOneIssue(entry: unknown): SentryIssue | undefined {
  const rec = asRecord(entry);
  if (!rec) return undefined;
  const id = typeof rec.id === "number" ? String(Math.floor(rec.id)) : str(rec.id);
  if (!id) return undefined;
  const shortId = str(rec.shortId) || id;
  const title = str(rec.title) || str(asRecord(rec.metadata)?.value) || shortId;
  const count = Math.max(0, Math.floor(finiteNum(rec.count) ?? 0));
  const userCount = Math.max(0, Math.floor(finiteNum(rec.userCount) ?? 0));
  const fallbackUrl = `https://sentry.io/issues/${encodeURIComponent(id)}/`;
  return {
    id,
    shortId,
    title,
    culprit: str(rec.culprit),
    level: str(rec.level).toLowerCase() || "error",
    status: str(rec.status).toLowerCase() || "unresolved",
    count,
    userCount,
    permalink: safeHttpUrl(rec.permalink, fallbackUrl),
    firstSeen: normalizeIso(rec.firstSeen),
    lastSeen: normalizeIso(rec.lastSeen),
  };
}

export function normalizeSentryIssues(
  raw: unknown,
  options: { level?: SentryLevelFilter; minEvents?: number; limit?: number } = {},
): SentryIssue[] {
  if (!Array.isArray(raw)) return [];
  const levelFilter = normalizeSentryLevel(options.level);
  const minEvents = clampInt(options.minEvents, 1, 1, 1_000_000);
  const limit = clampInt(options.limit, 15, 1, 50);

  const out: SentryIssue[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const issue = normalizeOneIssue(entry);
    if (!issue || seen.has(issue.id)) continue;
    if (issue.count < minEvents) continue;
    if (levelFilter !== "all" && issue.level !== levelFilter) continue;
    seen.add(issue.id);
    out.push(issue);
    if (out.length >= limit) break;
  }
  return out;
}

export function normalizeSentryEventSummary(raw: unknown): SentryEventSummary | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const tags: Array<{ key: string; value: string }> = [];
  if (Array.isArray(rec.tags)) {
    for (const t of rec.tags) {
      const tr = asRecord(t);
      const key = str(tr?.key);
      const value = str(tr?.value);
      if (key && value) tags.push({ key, value });
      if (tags.length >= 12) break;
    }
  }
  const envTag = tags.find((t) => t.key === "environment")?.value;
  const releaseObj = asRecord(rec.release);
  const release = str(releaseObj?.version) || str(rec.release) || tags.find((t) => t.key === "release")?.value || undefined;
  return {
    eventId: str(rec.eventID ?? rec.id) || undefined,
    message: str(rec.message) || str(rec.title) || undefined,
    release,
    environment: envTag || str(rec.environment) || undefined,
    dateCreated: normalizeIso(rec.dateCreated ?? rec.dateReceived),
    tags,
  };
}

export async function fetchSentryIssues(
  params: {
    organization: string;
    project: string;
    query?: string;
    level?: SentryLevelFilter;
    minEvents?: number;
    limit?: number;
  },
  options: SentryFetchOptions = {},
): Promise<SentryIssue[]> {
  const org = parseSentrySlug(params.organization);
  if (!org) throw new PluginHttpError("Sentry organization slug 无效（仅允许字母、数字、点、下划线和短横线）。");
  const project = parseSentrySlug(params.project);
  if (!project) throw new PluginHttpError("Sentry project slug 无效（仅允许字母、数字、点、下划线和短横线）。");

  const query = str(params.query) || "is:unresolved";
  const qs = new URLSearchParams({ query });
  const raw = await sentryRequestJson<unknown>(
    `/projects/${encodeURIComponent(org)}/${encodeURIComponent(project)}/issues/?${qs.toString()}`,
    options,
  );
  return normalizeSentryIssues(raw, {
    level: params.level,
    minEvents: params.minEvents,
    limit: params.limit,
  });
}

export async function fetchSentryIssueDetail(
  issueIdRaw: unknown,
  options: SentryFetchOptions = {},
): Promise<SentryIssueDetail> {
  const issueId = parseSentryIssueId(issueIdRaw);
  if (!issueId) {
    throw new PluginHttpError("Sentry Issue ID 格式无效：请填写纯数字 Issue ID。");
  }
  const rawIssue = await sentryRequestJson<unknown>(`/issues/${encodeURIComponent(issueId)}/`, options);
  const issue = normalizeOneIssue(rawIssue);
  if (!issue) {
    throw new PluginHttpError(`Sentry 返回的 Issue #${issueId} 数据格式无法解析。`);
  }

  let latestEvent: SentryEventSummary | undefined;
  try {
    const rawEvent = await sentryRequestJson<unknown>(
      `/issues/${encodeURIComponent(issueId)}/events/latest/`,
      { ...options, maxRetries: 0 },
    );
    latestEvent = normalizeSentryEventSummary(rawEvent);
  } catch {
    // Latest event may be unavailable or purged; keep core issue details.
  }

  return { issue, latestEvent };
}

function issueToSourceItem(issue: SentryIssue, project: string): SourceItem {
  const meta = [
    `项目: ${project}`,
    `编号: ${issue.shortId}`,
    `等级: ${issue.level.toUpperCase()}`,
    `状态: ${issue.status}`,
    `触发次数: ${issue.count} 次`,
    `影响用户: ${issue.userCount} 人`,
    issue.culprit ? `位置: ${issue.culprit}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    externalId: `sentry:${issue.id}:${issue.status}`,
    title: `[Sentry ${issue.level.toUpperCase()}] ${issue.shortId} ${issue.title}`.slice(0, 200),
    url: issue.permalink,
    abstract: meta,
    publishedAt: issue.lastSeen ?? issue.firstSeen,
  };
}

export async function fetchSentrySourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<SentryFetchOptions, "apiBaseUrl" | "authToken"> = {},
): Promise<SourceItem[]> {
  const organization = resolveOrganization(pluginConfig, source.config.organization);
  if (!organization) {
    throw new PluginHttpError("Sentry 来源缺少有效的 organization slug（请在插件设置或来源中配置）。");
  }
  const project = parseSentrySlug(source.config.project ?? pluginConfig.defaultProject);
  if (!project) {
    throw new PluginHttpError("Sentry 来源缺少有效的 project slug。");
  }

  const issues = await fetchSentryIssues(
    {
      organization,
      project,
      query: str(source.config.query) || "is:unresolved",
      level: normalizeSentryLevel(source.config.level),
      minEvents: clampInt(source.config.minEvents, 1, 1, 1_000_000),
      limit: clampInt(source.config.maxItems, 15, 1, 50),
    },
    {
      ...options,
      apiBaseUrl: str(pluginConfig.apiBaseUrl) || undefined,
      authToken: resolveAuthToken(pluginConfig),
    },
  );
  return issues.map((issue) => issueToSourceItem(issue, project));
}

export async function testSentryConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<SentryFetchOptions, "apiBaseUrl" | "authToken"> = {},
): Promise<PluginTestResult> {
  const authToken = resolveAuthToken(context.config);
  if (!authToken) {
    return { ok: false, message: "尚未配置 Sentry Auth Token：请在插件设置中填入后重试。" };
  }
  const org = resolveOrganization(context.config);
  if (!org) {
    return { ok: false, message: "尚未配置有效的 Sentry Organization slug。" };
  }

  try {
    const raw = await sentryRequestJson<unknown>(`/organizations/${encodeURIComponent(org)}/projects/`, {
      ...options,
      apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
      authToken,
    });
    const list = Array.isArray(raw) ? raw : [];
    const names = list
      .map((p) => str(asRecord(p)?.slug) || str(asRecord(p)?.name))
      .filter(Boolean)
      .slice(0, 4)
      .join("、");
    return {
      ok: true,
      message: `Sentry 连接正常（组织 ${org} 下共 ${list.length} 个项目${names ? `：${names}` : ""}）`,
      detail: { organization: org, projectCount: list.length },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatSentryIssueLine(issue: SentryIssue): string {
  const seen = issue.lastSeen ? issue.lastSeen.slice(0, 19).replace("T", " ") : "";
  const culprit = issue.culprit ? ` @ ${issue.culprit}` : "";
  return `- [${issue.level.toUpperCase()}] ${issue.shortId} (id=${issue.id}) ${issue.title}${culprit} · ${issue.count} 次 / ${issue.userCount} 用户${seen ? ` · 最近 ${seen}` : ""}\n  ${issue.permalink}`;
}

export const sentryPlugin: PluginManifest = {
  id: "sentry",
  name: "Sentry 线上异常",
  description: "接入 Sentry（云端或自建），监控项目未解决异常、频次暴增与影响用户数，并支持查看异常详情与最新事件。",
  icon: "🚨",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "第一时间捕获线上致命报错（fatal/error）与高频回归，辅助研发快速定位发布版本与故障位置。",
  setupHint: "在 Sentry User Settings → Auth Tokens 创建含 project:read 与 event:read 权限的 Token 并填写组织 slug。",
  fields: [
    {
      key: "authToken",
      label: "Sentry Auth Token",
      type: "password",
      required: true,
      secret: true,
      placeholder: "sntrys_...",
      hint: "仅保存在本地 config.json，不返回前端（也可通过环境变量 SENTRY_AUTH_TOKEN 提供）。",
    },
    {
      key: "organization",
      label: "Organization Slug",
      type: "text",
      required: true,
      placeholder: "my-org",
      hint: "Sentry URL 中 organizations/<slug> 对应的组织标识。",
    },
    {
      key: "defaultProject",
      label: "默认 Project Slug（可选）",
      type: "text",
      placeholder: "web-frontend",
      hint: "对话中未指定 project 时默认查询该项目。",
    },
    {
      key: "apiBaseUrl",
      label: "Sentry API 地址（可选）",
      type: "url",
      default: DEFAULT_SENTRY_API_BASE,
      placeholder: DEFAULT_SENTRY_API_BASE,
      hint: "默认 https://sentry.io/api/0；自建 Sentry 请改为 https://sentry.example.com/api/0。",
    },
  ],
  source: {
    types: ["sentry"],
    label: "Sentry 异常监控",
    description: "定时轮询指定项目的未解决异常，支持按错误等级与最小事件次数过滤。",
    observe: "poll",
    sourceFields: [
      {
        key: "organization",
        label: "Organization Slug（可选覆盖）",
        type: "text",
        placeholder: "留空使用插件全局配置",
      },
      {
        key: "project",
        label: "Project Slug",
        type: "text",
        required: true,
        placeholder: "例如 backend-api",
      },
      {
        key: "query",
        label: "Sentry 检索条件",
        type: "text",
        default: "is:unresolved",
        placeholder: "is:unresolved",
      },
      {
        key: "level",
        label: "错误等级过滤",
        type: "select",
        default: "all",
        options: [
          { value: "all", label: "全部等级" },
          { value: "fatal", label: "仅 Fatal" },
          { value: "error", label: "仅 Error" },
          { value: "warning", label: "仅 Warning" },
        ],
      },
      {
        key: "minEvents",
        label: "最小触发次数阈值",
        type: "number",
        default: 1,
        min: 1,
        max: 1000000,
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
    fetch: ({ source, config }) => fetchSentrySourceItems(source, config),
  },
  tools: [
    {
      name: "sentry_issues",
      label: "查 Sentry 异常列表",
      description: "Query Sentry project issues with optional search query, level filter, and minimum event count.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          organization: { type: "string", description: "Sentry organization slug (optional, defaults to plugin config)" },
          project: { type: "string", description: "Sentry project slug (optional if defaultProject or source is configured)" },
          query: { type: "string", description: "Sentry search query (default 'is:unresolved')" },
          level: { type: "string", enum: ["all", "fatal", "error", "warning"], description: "Level filter (default all)" },
          minEvents: { type: "number", description: "Minimum event count (default 1)" },
          limit: { type: "number", description: "Max issues to return (1-50, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const org = resolveOrganization(context.config, args.organization);
        if (!org) return toolFail("需要配置 Sentry organization slug（在插件设置中填入或作为参数传入）。");
        const project = resolveProject(context, args.project);
        if (!project) return toolFail("需要提供 Sentry project slug，或在插件设置中配置默认项目。");
        try {
          const issues = await fetchSentryIssues(
            {
              organization: org,
              project,
              query: str(args.query) || "is:unresolved",
              level: normalizeSentryLevel(args.level),
              minEvents: clampInt(args.minEvents, 1, 1, 1_000_000),
              limit: clampInt(args.limit, 15, 1, 50),
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              authToken: resolveAuthToken(context.config),
            },
          );
          if (!issues.length) return toolOk(`Sentry 项目 ${org}/${project} 暂无符合条件的异常。`);
          return toolOk(`Sentry ${org}/${project} 匹配到 ${issues.length} 条异常：\n${issues.map(formatSentryIssueLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "sentry_issue_detail",
      label: "查 Sentry 异常详情",
      description: "Fetch detailed metadata and latest event summary for a specific Sentry issue ID.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          issueId: { type: "string", description: "Numeric Sentry issue ID" },
        },
        required: ["issueId"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const { issue, latestEvent } = await fetchSentryIssueDetail(args.issueId, {
            apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
            authToken: resolveAuthToken(context.config),
          });
          const lines = [
            `异常: ${issue.shortId} (${issue.id})`,
            `标题: ${issue.title}`,
            `等级/状态: ${issue.level.toUpperCase()} / ${issue.status}`,
            issue.culprit ? `位置: ${issue.culprit}` : "",
            `统计: ${issue.count} 次触发 · ${issue.userCount} 名影响用户`,
            issue.firstSeen ? `首次出现: ${issue.firstSeen}` : "",
            issue.lastSeen ? `最近出现: ${issue.lastSeen}` : "",
            `链接: ${issue.permalink}`,
          ].filter(Boolean);

          if (latestEvent) {
            lines.push(
              "",
              "最新事件摘要:",
              latestEvent.eventId ? `- Event ID: ${latestEvent.eventId}` : "",
              latestEvent.environment ? `- 环境: ${latestEvent.environment}` : "",
              latestEvent.release ? `- 发布版本: ${latestEvent.release}` : "",
              latestEvent.message ? `- 消息: ${latestEvent.message.slice(0, 400)}` : "",
              latestEvent.tags.length
                ? `- 标签: ${latestEvent.tags.map((t) => `${t.key}=${t.value}`).join(", ")}`
                : "",
            );
          }
          return toolOk(lines.filter((l, i) => i === 0 || l !== "" || lines[i - 1] !== "").join("\n"));
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【Sentry 线上异常插件】\n" +
    "- 汇报异常时突出 shortId、错误等级、触发次数、影响用户数、culprit 故障位置与最近出现时间。\n" +
    "- 需要查看某条异常的最新环境/版本号时可调用 sentry_issue_detail；禁止猜测或编造堆栈信息。",
  chatHint: "可检索 Sentry 线上未解决异常并查看指定异常的最新事件上下文。",
  test: (context) => testSentryConnection(context),
};
