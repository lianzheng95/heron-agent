import type { SourceItem } from "../../types.js";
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

export const DEFAULT_GITLAB_API_BASE = "https://gitlab.com/api/v4";

export type GitlabWatchKind = "merge_requests" | "issues" | "pipelines" | "releases";
export type GitlabStateFilter = "opened" | "failed" | "all";

export interface GitlabFetchOptions {
  apiBaseUrl?: string;
  token?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface GitlabProjectRef {
  id: string;
  encodedId: string;
  display: string;
}

export interface GitlabMergeRequest {
  id: number;
  iid: number;
  title: string;
  description: string;
  state: string;
  draft: boolean;
  sourceBranch?: string;
  targetBranch?: string;
  author?: string;
  labels: string[];
  webUrl: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface GitlabIssue {
  id: number;
  iid: number;
  title: string;
  description: string;
  state: string;
  author?: string;
  assignees: string[];
  labels: string[];
  webUrl: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface GitlabPipeline {
  id: number;
  iid?: number;
  status: string;
  ref: string;
  sha: string;
  source?: string;
  webUrl: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface GitlabRelease {
  tagName: string;
  name: string;
  description: string;
  author?: string;
  webUrl: string;
  releasedAt?: string;
  createdAt?: string;
}

/**
 * Parse a GitLab project reference: numeric ID (`12345`), path (`group/subgroup/repo`),
 * or full GitLab URL (`https://gitlab.com/group/subgroup/repo` or `.../-/merge_requests`).
 * Rejects path traversal and invalid segment names.
 */
export function parseGitlabProject(raw: unknown): GitlabProjectRef | undefined {
  let text = str(raw);
  if (!text) return undefined;

  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      let pathname = url.pathname.replace(/^\/+|\/+$/g, "");
      const dashIdx = pathname.indexOf("/-/");
      if (dashIdx >= 0) {
        pathname = pathname.slice(0, dashIdx);
      }
      text = pathname;
    } catch {
      return undefined;
    }
  }

  text = text.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  if (!text) return undefined;

  if (/^\d{1,12}$/.test(text)) {
    return { id: text, encodedId: text, display: text };
  }

  if (text.includes("..") || text.includes("\\") || text.includes("?") || text.includes("#")) {
    return undefined;
  }

  const segments = text.split("/");
  if (segments.length < 2 || segments.length > 20) return undefined;
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || !/^[A-Za-z0-9._-]{1,100}$/.test(seg)) {
      return undefined;
    }
  }

  const normalized = segments.join("/");
  return {
    id: normalized,
    encodedId: encodeURIComponent(normalized),
    display: normalized,
  };
}

export function normalizeGitlabWatch(raw: unknown): GitlabWatchKind {
  const value = str(raw).toLowerCase();
  if (value === "issues" || value === "pipelines" || value === "releases" || value === "merge_requests") {
    return value;
  }
  return "merge_requests";
}

export function normalizeGitlabState(raw: unknown): GitlabStateFilter {
  const value = str(raw).toLowerCase();
  if (value === "failed" || value === "all" || value === "opened") return value;
  return "opened";
}

function resolveToken(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate = str(explicit) || str(config.token) || str(process.env.GITLAB_TOKEN);
  return candidate || undefined;
}

export function resolveGitlabProject(
  context: Pick<PluginToolContext, "config" | "store">,
  explicit?: unknown,
): GitlabProjectRef | undefined {
  const direct = parseGitlabProject(explicit);
  if (direct) return direct;
  const fromConfig = parseGitlabProject(context.config.defaultProject);
  if (fromConfig) return fromConfig;
  for (const source of context.store.listSources()) {
    if (source.type !== "gitlab") continue;
    const fromSource = parseGitlabProject(source.config.project);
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

function deriveWebOrigin(apiBaseUrl?: string): string {
  const base = normalizeBaseUrl(apiBaseUrl, DEFAULT_GITLAB_API_BASE);
  try {
    return new URL(base).origin;
  } catch {
    return "https://gitlab.com";
  }
}

export async function gitlabRequestJson<T>(
  endpointPath: string,
  options: GitlabFetchOptions = {},
): Promise<T> {
  const token = str(options.token);
  if (!token) {
    throw new PluginHttpError("尚未配置 GitLab Personal Access Token：请在「插件 → GitLab 仓库与流水线」填入 Token。");
  }
  const base = normalizeBaseUrl(options.apiBaseUrl, DEFAULT_GITLAB_API_BASE);
  const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;
  return pluginRequestJson<T>(url, {
    headers: { "PRIVATE-TOKEN": token },
    providerLabel: "GitLab",
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
}

export function normalizeGitlabMergeRequests(
  raw: unknown,
  options: { projectDisplay: string; webOrigin?: string; limit?: number },
): GitlabMergeRequest[] {
  if (!Array.isArray(raw)) return [];
  const limit = clampInt(options.limit, 15, 1, 50);
  const origin = options.webOrigin ?? "https://gitlab.com";
  const out: GitlabMergeRequest[] = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const id = finiteNum(rec.id);
    const iid = finiteNum(rec.iid) ?? id;
    if (id === undefined || iid === undefined) continue;
    const title = str(rec.title) || `!${Math.floor(iid)}`;
    const labels = Array.isArray(rec.labels) ? rec.labels.map((l) => str(l)).filter(Boolean) : [];
    const fallbackUrl = `${origin}/${options.projectDisplay}/-/merge_requests/${Math.floor(iid)}`;
    out.push({
      id: Math.floor(id),
      iid: Math.floor(iid),
      title,
      description: str(rec.description).replace(/\r\n/g, "\n").slice(0, 3_000),
      state: str(rec.state) || "opened",
      draft: Boolean(rec.draft ?? rec.work_in_progress),
      sourceBranch: str(rec.source_branch) || undefined,
      targetBranch: str(rec.target_branch) || undefined,
      author: str(asRecord(rec.author)?.username) || str(asRecord(rec.author)?.name) || undefined,
      labels,
      webUrl: safeHttpUrl(rec.web_url, fallbackUrl),
      createdAt: normalizeIso(rec.created_at),
      updatedAt: normalizeIso(rec.updated_at),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function normalizeGitlabIssues(
  raw: unknown,
  options: { projectDisplay: string; webOrigin?: string; limit?: number },
): GitlabIssue[] {
  if (!Array.isArray(raw)) return [];
  const limit = clampInt(options.limit, 15, 1, 50);
  const origin = options.webOrigin ?? "https://gitlab.com";
  const out: GitlabIssue[] = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const id = finiteNum(rec.id);
    const iid = finiteNum(rec.iid) ?? id;
    if (id === undefined || iid === undefined) continue;
    const labels = Array.isArray(rec.labels) ? rec.labels.map((l) => str(l)).filter(Boolean) : [];
    const assignees = Array.isArray(rec.assignees)
      ? rec.assignees.map((a) => str(asRecord(a)?.username) || str(asRecord(a)?.name)).filter(Boolean)
      : [];
    const fallbackUrl = `${origin}/${options.projectDisplay}/-/issues/${Math.floor(iid)}`;
    out.push({
      id: Math.floor(id),
      iid: Math.floor(iid),
      title: str(rec.title) || `#${Math.floor(iid)}`,
      description: str(rec.description).replace(/\r\n/g, "\n").slice(0, 3_000),
      state: str(rec.state) || "opened",
      author: str(asRecord(rec.author)?.username) || str(asRecord(rec.author)?.name) || undefined,
      assignees,
      labels,
      webUrl: safeHttpUrl(rec.web_url, fallbackUrl),
      createdAt: normalizeIso(rec.created_at),
      updatedAt: normalizeIso(rec.updated_at),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function normalizeGitlabPipelines(
  raw: unknown,
  options: { projectDisplay: string; webOrigin?: string; limit?: number },
): GitlabPipeline[] {
  if (!Array.isArray(raw)) return [];
  const limit = clampInt(options.limit, 15, 1, 50);
  const origin = options.webOrigin ?? "https://gitlab.com";
  const out: GitlabPipeline[] = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const id = finiteNum(rec.id);
    if (id === undefined) continue;
    const iid = finiteNum(rec.iid);
    const fallbackUrl = `${origin}/${options.projectDisplay}/-/pipelines/${Math.floor(id)}`;
    out.push({
      id: Math.floor(id),
      iid: iid !== undefined ? Math.floor(iid) : undefined,
      status: str(rec.status) || "unknown",
      ref: str(rec.ref) || "unknown",
      sha: str(rec.sha).slice(0, 12),
      source: str(rec.source) || undefined,
      webUrl: safeHttpUrl(rec.web_url, fallbackUrl),
      createdAt: normalizeIso(rec.created_at),
      updatedAt: normalizeIso(rec.updated_at),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function normalizeGitlabReleases(
  raw: unknown,
  options: { projectDisplay: string; webOrigin?: string; limit?: number },
): GitlabRelease[] {
  if (!Array.isArray(raw)) return [];
  const limit = clampInt(options.limit, 15, 1, 50);
  const origin = options.webOrigin ?? "https://gitlab.com";
  const out: GitlabRelease[] = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const tagName = str(rec.tag_name);
    if (!tagName) continue;
    const links = asRecord(rec._links);
    const fallbackUrl = `${origin}/${options.projectDisplay}/-/releases/${encodeURIComponent(tagName)}`;
    out.push({
      tagName,
      name: str(rec.name) || tagName,
      description: str(rec.description).replace(/\r\n/g, "\n").slice(0, 3_000),
      author: str(asRecord(rec.author)?.username) || str(asRecord(rec.author)?.name) || undefined,
      webUrl: safeHttpUrl(links?.self, fallbackUrl),
      releasedAt: normalizeIso(rec.released_at),
      createdAt: normalizeIso(rec.created_at),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export async function fetchGitlabMergeRequests(
  projectRaw: unknown,
  options: GitlabFetchOptions & { state?: string; query?: string; limit?: number } = {},
): Promise<{ project: GitlabProjectRef; items: GitlabMergeRequest[] }> {
  const project = parseGitlabProject(projectRaw);
  if (!project) throw new PluginHttpError("GitLab 项目格式无效：请填写数字 ID、group/project 或项目链接。");
  const limit = clampInt(options.limit, 15, 1, 50);
  const qs = new URLSearchParams({
    per_page: String(limit),
    order_by: "updated_at",
    sort: "desc",
  });
  const state = str(options.state).toLowerCase();
  if (state === "opened" || state === "closed" || state === "merged" || state === "all") {
    qs.set("state", state);
  } else {
    qs.set("state", "opened");
  }
  const query = str(options.query);
  if (query) qs.set("search", query);

  const data = await gitlabRequestJson<unknown>(`/projects/${project.encodedId}/merge_requests?${qs.toString()}`, options);
  return {
    project,
    items: normalizeGitlabMergeRequests(data, {
      projectDisplay: project.display,
      webOrigin: deriveWebOrigin(options.apiBaseUrl),
      limit,
    }),
  };
}

export async function fetchGitlabIssues(
  projectRaw: unknown,
  options: GitlabFetchOptions & { state?: string; query?: string; limit?: number } = {},
): Promise<{ project: GitlabProjectRef; items: GitlabIssue[] }> {
  const project = parseGitlabProject(projectRaw);
  if (!project) throw new PluginHttpError("GitLab 项目格式无效：请填写数字 ID、group/project 或项目链接。");
  const limit = clampInt(options.limit, 15, 1, 50);
  const qs = new URLSearchParams({
    per_page: String(limit),
    order_by: "updated_at",
    sort: "desc",
  });
  const state = str(options.state).toLowerCase();
  if (state === "opened" || state === "closed" || state === "all") {
    qs.set("state", state);
  } else {
    qs.set("state", "opened");
  }
  const query = str(options.query);
  if (query) qs.set("search", query);

  const data = await gitlabRequestJson<unknown>(`/projects/${project.encodedId}/issues?${qs.toString()}`, options);
  return {
    project,
    items: normalizeGitlabIssues(data, {
      projectDisplay: project.display,
      webOrigin: deriveWebOrigin(options.apiBaseUrl),
      limit,
    }),
  };
}

export async function fetchGitlabPipelines(
  projectRaw: unknown,
  options: GitlabFetchOptions & { status?: string; ref?: string; limit?: number } = {},
): Promise<{ project: GitlabProjectRef; items: GitlabPipeline[] }> {
  const project = parseGitlabProject(projectRaw);
  if (!project) throw new PluginHttpError("GitLab 项目格式无效：请填写数字 ID、group/project 或项目链接。");
  const limit = clampInt(options.limit, 15, 1, 50);
  const qs = new URLSearchParams({ per_page: String(limit) });
  const status = str(options.status).toLowerCase();
  if (status && status !== "all" && status !== "opened") {
    qs.set("status", status);
  }
  const ref = str(options.ref);
  if (ref) qs.set("ref", ref);

  const data = await gitlabRequestJson<unknown>(`/projects/${project.encodedId}/pipelines?${qs.toString()}`, options);
  return {
    project,
    items: normalizeGitlabPipelines(data, {
      projectDisplay: project.display,
      webOrigin: deriveWebOrigin(options.apiBaseUrl),
      limit,
    }),
  };
}

export async function fetchGitlabReleases(
  projectRaw: unknown,
  options: GitlabFetchOptions & { limit?: number } = {},
): Promise<{ project: GitlabProjectRef; items: GitlabRelease[] }> {
  const project = parseGitlabProject(projectRaw);
  if (!project) throw new PluginHttpError("GitLab 项目格式无效：请填写数字 ID、group/project 或项目链接。");
  const limit = clampInt(options.limit, 15, 1, 50);
  const qs = new URLSearchParams({ per_page: String(limit) });

  const data = await gitlabRequestJson<unknown>(`/projects/${project.encodedId}/releases?${qs.toString()}`, options);
  return {
    project,
    items: normalizeGitlabReleases(data, {
      projectDisplay: project.display,
      webOrigin: deriveWebOrigin(options.apiBaseUrl),
      limit,
    }),
  };
}

export async function fetchGitlabSourceItems(
  source: { config: Record<string, unknown> },
  pluginConfig: Record<string, unknown>,
  options: Omit<GitlabFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<SourceItem[]> {
  const project = parseGitlabProject(source.config.project ?? pluginConfig.defaultProject);
  if (!project) {
    throw new PluginHttpError("GitLab 来源缺少有效的项目标识（group/project 或数字 ID）。");
  }
  const watch = normalizeGitlabWatch(source.config.watch);
  const state = normalizeGitlabState(source.config.state);
  const query = str(source.config.query) || undefined;
  const maxItems = clampInt(source.config.maxItems, 15, 1, 50);
  const reqOpts: GitlabFetchOptions = {
    ...options,
    apiBaseUrl: str(pluginConfig.apiBaseUrl) || undefined,
    token: resolveToken(pluginConfig),
  };

  if (watch === "merge_requests") {
    const mrState = state === "all" ? "all" : "opened";
    const { items } = await fetchGitlabMergeRequests(project.id, { ...reqOpts, state: mrState, query, limit: maxItems });
    return items.map((mr) => {
      const meta = [
        `状态: ${mr.state}${mr.draft ? " (draft)" : ""}`,
        mr.author ? `作者: @${mr.author}` : "",
        mr.sourceBranch && mr.targetBranch ? `分支: ${mr.sourceBranch} → ${mr.targetBranch}` : "",
        mr.labels.length ? `标签: ${mr.labels.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        externalId: `gitlab:merge_requests:${project.display}:${mr.iid}:${mr.updatedAt ?? mr.state}`,
        title: `[MR !${mr.iid}] ${project.display}: ${mr.title}`.slice(0, 200),
        url: mr.webUrl,
        abstract: [meta, mr.description].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
        publishedAt: mr.updatedAt ?? mr.createdAt,
      };
    });
  }

  if (watch === "issues") {
    const issueState = state === "all" ? "all" : "opened";
    const { items } = await fetchGitlabIssues(project.id, { ...reqOpts, state: issueState, query, limit: maxItems });
    return items.map((issue) => {
      const meta = [
        `状态: ${issue.state}`,
        issue.author ? `作者: @${issue.author}` : "",
        issue.assignees.length ? `负责人: ${issue.assignees.map((a) => `@${a}`).join(", ")}` : "",
        issue.labels.length ? `标签: ${issue.labels.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        externalId: `gitlab:issues:${project.display}:${issue.iid}:${issue.updatedAt ?? issue.state}`,
        title: `[Issue #${issue.iid}] ${project.display}: ${issue.title}`.slice(0, 200),
        url: issue.webUrl,
        abstract: [meta, issue.description].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
        publishedAt: issue.updatedAt ?? issue.createdAt,
      };
    });
  }

  if (watch === "pipelines") {
    const pipeStatus = state === "failed" ? "failed" : undefined;
    const { items } = await fetchGitlabPipelines(project.id, {
      ...reqOpts,
      status: pipeStatus,
      ref: query,
      limit: maxItems,
    });
    return items.map((pipe) => {
      const meta = [
        `状态: ${pipe.status}`,
        `分支/Ref: ${pipe.ref}`,
        pipe.sha ? `提交: ${pipe.sha}` : "",
        pipe.source ? `触发方式: ${pipe.source}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        externalId: `gitlab:pipelines:${project.display}:${pipe.id}:${pipe.status}`,
        title: `[Pipeline #${pipe.id} · ${pipe.status}] ${project.display} (${pipe.ref})`.slice(0, 200),
        url: pipe.webUrl,
        abstract: meta,
        publishedAt: pipe.updatedAt ?? pipe.createdAt,
      };
    });
  }

  const { items } = await fetchGitlabReleases(project.id, { ...reqOpts, limit: maxItems });
  const filtered = query
    ? items.filter((r) => `${r.tagName}\n${r.name}\n${r.description}`.toLowerCase().includes(query.toLowerCase()))
    : items;
  return filtered.map((rel) => {
    const meta = [
      `标签: ${rel.tagName}`,
      rel.author ? `发布者: @${rel.author}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      externalId: `gitlab:releases:${project.display}:${rel.tagName}:${rel.releasedAt ?? "release"}`,
      title: `[Release] ${project.display} ${rel.tagName}${rel.name !== rel.tagName ? ` — ${rel.name}` : ""}`.slice(0, 200),
      url: rel.webUrl,
      abstract: [meta, rel.description].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
      publishedAt: rel.releasedAt ?? rel.createdAt,
    };
  });
}

export async function testGitlabConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<GitlabFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<PluginTestResult> {
  const token = resolveToken(context.config);
  if (!token) {
    return { ok: false, message: "尚未配置 GitLab Personal Access Token：请在插件设置中填入后重试。" };
  }
  try {
    const data = await gitlabRequestJson<Record<string, unknown>>("/user", {
      ...options,
      apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
      token,
    });
    const username = str(data?.username);
    const name = str(data?.name);
    const label = username ? `@${username}${name ? ` (${name})` : ""}` : name || "已认证用户";
    return {
      ok: true,
      message: `GitLab 连接正常（当前账号 ${label}）`,
      detail: { username: username || undefined, name: name || undefined },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatMrLine(mr: GitlabMergeRequest): string {
  const branch = mr.sourceBranch && mr.targetBranch ? ` (${mr.sourceBranch} → ${mr.targetBranch})` : "";
  const author = mr.author ? ` · @${mr.author}` : "";
  return `- !${mr.iid} [${mr.state}${mr.draft ? ", draft" : ""}] ${mr.title}${branch}${author}\n  ${mr.webUrl}`;
}

function formatIssueLine(issue: GitlabIssue): string {
  const labels = issue.labels.length ? ` [${issue.labels.join(", ")}]` : "";
  const author = issue.author ? ` · @${issue.author}` : "";
  return `- #${issue.iid} [${issue.state}] ${issue.title}${labels}${author}\n  ${issue.webUrl}`;
}

function formatPipelineLine(pipe: GitlabPipeline): string {
  const when = (pipe.updatedAt ?? pipe.createdAt)?.slice(0, 19).replace("T", " ") ?? "";
  return `- #${pipe.id} [${pipe.status}] ref=${pipe.ref} (${pipe.sha})${when ? ` · ${when}` : ""}\n  ${pipe.webUrl}`;
}

export const gitlabPlugin: PluginManifest = {
  id: "gitlab",
  name: "GitLab 仓库与流水线",
  description: "接入 GitLab（官方或自建实例），追踪项目 Merge Requests、Issues、CI/CD Pipelines 与 Releases 动态。",
  icon: "🦊",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "紧盯团队 GitLab 仓库的合并请求、失败流水线、缺陷单与发版，减少研发协作漏看。",
  setupHint: "在 GitLab 个人设置 → Access Tokens 生成具有 read_api 权限的 Token 填入下方，自建实例需修改 API 地址。",
  fields: [
    {
      key: "token",
      label: "GitLab Personal Access Token",
      type: "password",
      required: true,
      secret: true,
      placeholder: "glpat-...",
      hint: "仅保存在本地 config.json，不返回前端（也可通过环境变量 GITLAB_TOKEN 提供）。",
    },
    {
      key: "defaultProject",
      label: "默认项目（可选）",
      type: "text",
      placeholder: "group/project 或数字项目 ID",
      hint: "对话中未指定项目时默认查询该项目；留空则尝试读取已配置的第一个 GitLab 来源。",
    },
    {
      key: "apiBaseUrl",
      label: "GitLab API 地址（可选）",
      type: "url",
      default: DEFAULT_GITLAB_API_BASE,
      placeholder: DEFAULT_GITLAB_API_BASE,
      hint: "默认 https://gitlab.com/api/v4；自建 GitLab 请填 https://your-gitlab.example.com/api/v4。",
    },
  ],
  source: {
    types: ["gitlab"],
    label: "GitLab 项目动态",
    description: "定时轮询指定 GitLab 项目的 Merge Requests、Issues、Pipelines 或 Releases。",
    observe: "poll",
    sourceFields: [
      {
        key: "project",
        label: "项目路径或数字 ID",
        type: "text",
        required: true,
        placeholder: "group/subgroup/repo、12345 或项目链接",
      },
      {
        key: "watch",
        label: "关注对象",
        type: "select",
        default: "merge_requests",
        options: [
          { value: "merge_requests", label: "Merge Requests (MR)" },
          { value: "issues", label: "Issues" },
          { value: "pipelines", label: "CI/CD Pipelines" },
          { value: "releases", label: "Releases 版本发布" },
        ],
      },
      {
        key: "state",
        label: "状态筛选",
        type: "select",
        default: "opened",
        options: [
          { value: "opened", label: "进行中 / 未关闭 (opened)" },
          { value: "failed", label: "仅失败流水线 (failed)" },
          { value: "all", label: "全部状态 (all)" },
        ],
      },
      {
        key: "query",
        label: "搜索关键词或分支名（可选）",
        type: "text",
        placeholder: "MR/Issue 搜索词，或 Pipeline 分支 ref（如 main）",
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
    fetch: ({ source, config }) => fetchGitlabSourceItems(source, config),
  },
  tools: [
    {
      name: "gitlab_merge_requests",
      label: "查 GitLab MR",
      description: "List recent Merge Requests for a GitLab project.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          project: { type: "string", description: "GitLab project path (group/repo), numeric ID, or URL (optional if defaultProject is configured)" },
          state: { type: "string", enum: ["opened", "closed", "merged", "all"], description: "MR state filter (default opened)" },
          query: { type: "string", description: "Optional search keyword" },
          limit: { type: "number", description: "Max items (1-50, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const target = resolveGitlabProject(context, args.project);
        if (!target) return toolFail("需要提供 GitLab project（如 group/repo 或数字 ID），或在插件设置中配置默认项目。");
        try {
          const { project, items } = await fetchGitlabMergeRequests(target.id, {
            apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
            token: resolveToken(context.config),
            state: str(args.state) || "opened",
            query: str(args.query) || undefined,
            limit: clampInt(args.limit, 15, 1, 50),
          });
          if (!items.length) return toolOk(`GitLab 项目 ${project.display} 暂无匹配的 Merge Requests。`);
          return toolOk(`GitLab 项目 ${project.display} 最近 ${items.length} 条 MR：\n${items.map(formatMrLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "gitlab_issues",
      label: "查 GitLab Issues",
      description: "List recent Issues for a GitLab project.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          project: { type: "string", description: "GitLab project path, numeric ID, or URL" },
          state: { type: "string", enum: ["opened", "closed", "all"], description: "Issue state filter (default opened)" },
          query: { type: "string", description: "Optional search keyword" },
          limit: { type: "number", description: "Max items (1-50, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const target = resolveGitlabProject(context, args.project);
        if (!target) return toolFail("需要提供 GitLab project（如 group/repo 或数字 ID），或在插件设置中配置默认项目。");
        try {
          const { project, items } = await fetchGitlabIssues(target.id, {
            apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
            token: resolveToken(context.config),
            state: str(args.state) || "opened",
            query: str(args.query) || undefined,
            limit: clampInt(args.limit, 15, 1, 50),
          });
          if (!items.length) return toolOk(`GitLab 项目 ${project.display} 暂无匹配的 Issues。`);
          return toolOk(`GitLab 项目 ${project.display} 最近 ${items.length} 条 Issues：\n${items.map(formatIssueLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "gitlab_pipelines",
      label: "查 GitLab 流水线",
      description: "List recent CI/CD pipelines for a GitLab project, optionally filtered by status or branch ref.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          project: { type: "string", description: "GitLab project path, numeric ID, or URL" },
          status: { type: "string", description: "Pipeline status filter (e.g. failed, running, success, all)" },
          ref: { type: "string", description: "Optional branch or tag ref" },
          limit: { type: "number", description: "Max items (1-50, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const target = resolveGitlabProject(context, args.project);
        if (!target) return toolFail("需要提供 GitLab project（如 group/repo 或数字 ID），或在插件设置中配置默认项目。");
        try {
          const { project, items } = await fetchGitlabPipelines(target.id, {
            apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
            token: resolveToken(context.config),
            status: str(args.status) || undefined,
            ref: str(args.ref) || undefined,
            limit: clampInt(args.limit, 15, 1, 50),
          });
          if (!items.length) return toolOk(`GitLab 项目 ${project.display} 暂无匹配的 CI/CD Pipelines。`);
          return toolOk(`GitLab 项目 ${project.display} 最近 ${items.length} 条流水线：\n${items.map(formatPipelineLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【GitLab 仓库与流水线插件】\n" +
    "- 汇总 MR、Issue 或失败流水线时标注编号（!iid / #iid / #pipelineId）、分支、状态与链接，突出阻塞项与故障原因。\n" +
    "- 需要补充上下文时可调用 gitlab_merge_requests / gitlab_issues / gitlab_pipelines，禁止编造未返回的流水线状态。",
  chatHint: "可查询 GitLab 项目的 Merge Requests、Issues 与 CI/CD 流水线状态。",
  test: (context) => testGitlabConnection(context),
};
