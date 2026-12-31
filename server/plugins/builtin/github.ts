import { SafeFetchError, assertPublicUrl } from "../../net.js";
import { fetchWithSafeRedirects } from "../http-kit.js";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext, ToolExecutionResult } from "../types.js";
import { USER_AGENT } from "../../version.js";
import { describeSample, type ReleaseRequest } from "../../github-evidence.js";

export const DEFAULT_GITHUB_API_BASE = "https://api.github.com";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 2;

export type GithubWatchKind = "releases" | "issues" | "pulls" | "all";

export interface GithubFetchOptions {
  apiBaseUrl?: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface GithubRelease {
  creationFallback?: boolean;
  unknownTrack?: boolean;
  id: number | string;
  tagName: string;
  name: string;
  body: string;
  htmlUrl: string;
  publishedAt?: string;
  prerelease: boolean;
  draft: boolean;
  author?: string;
}

export interface GithubIssueOrPr {
  number: number;
  isPullRequest: boolean;
  title: string;
  body: string;
  state: string;
  htmlUrl: string;
  createdAt?: string;
  updatedAt?: string;
  author?: string;
  labels: string[];
  draft?: boolean;
  comments: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function safeHttpUrl(value: unknown): string {
  const candidate = str(value);
  return /^https?:\/\//i.test(candidate) ? candidate : "";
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

/**
 * Parse `"owner/repo"` or `"https://github.com/owner/repo(.git)"` into a clean
 * `{ owner, repo, slug }` tuple. Rejects traversal and invalid GitHub names.
 */
export function parseGithubRepo(raw: unknown): { owner: string; repo: string; slug: string } | undefined {
  let text = str(raw);
  if (!text) return undefined;
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      const parts = url.pathname.replace(/^\/+|\/+$/g, "").split("/");
      if (parts.length < 2) return undefined;
      text = `${parts[0]}/${parts[1]}`;
    } catch {
      return undefined;
    }
  }
  text = text.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  const parts = text.split("/");
  if (parts.length !== 2) return undefined;
  const [owner, repo] = parts;
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) return undefined;
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(repo) || repo === "." || repo === "..") return undefined;
  return { owner, repo, slug: `${owner}/${repo}` };
}

export function normalizeGithubKind(raw: unknown): GithubWatchKind {
  const value = str(raw).toLowerCase();
  if (value === "issues" || value === "pulls" || value === "all" || value === "releases") return value;
  return "releases";
}

function normalizeApiBase(raw: unknown): string {
  const base = str(raw) || DEFAULT_GITHUB_API_BASE;
  return base.replace(/\/+$/, "");
}

function resolveToken(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate = str(explicit) || str(config.token) || str(process.env.GITHUB_TOKEN);
  return candidate || undefined;
}

export function resolveGithubRepo(
  context: Pick<PluginToolContext, "config" | "store">,
  explicit?: unknown,
): { owner: string; repo: string; slug: string } | undefined {
  const direct = parseGithubRepo(explicit);
  if (direct) return direct;
  const fromConfig = parseGithubRepo(context.config.defaultRepo);
  if (fromConfig) return fromConfig;
  for (const source of context.store.listSources()) {
    if (source.type !== "github") continue;
    const fromSource = parseGithubRepo(source.config.repo);
    if (fromSource) return fromSource;
  }
  return undefined;
}

function formatRateLimitReset(header: string | null): string {
  const seconds = Number(header);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 8640000000000) return "";
  return `（配额将于 ${new Date(seconds * 1000).toISOString()} 重置）`;
}

// Only the anonymous GitHub.com REST core bucket is shared. Cache no
// request contents, tokens or repository information. Custom origins,
// injected transports and authenticated callers do not share a cooldown.
const anonymousReset = new WeakMap<typeof fetch,number>();

export class GithubApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "GithubApiError";
    this.status = status;
  }
}

/**
 * Resilient GitHub REST request with SSRF guard, timeout, bounded retry on
 * transient 5xx/network errors, and actionable Chinese error messages.
 */
export async function githubRequestJson<T>(
  endpointPath: string,
  options: GithubFetchOptions & { repoLabel?: string } = {},
): Promise<{ data: T; rateRemaining?: number; rateLimit?: number }> {
  const base = normalizeApiBase(options.apiBaseUrl);
  const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;
  if (!options.skipPublicUrlCheck) {
    await assertPublicUrl(url);
  }

  const doFetch = options.fetchImpl ?? fetch;
  const anonymous = !options.token && base===DEFAULT_GITHUB_API_BASE && /^\/repos\//.test(endpointPath);
  const blockedUntil = anonymous ? anonymousReset.get(doFetch) : undefined;
  if(blockedUntil && blockedUntil>Date.now()){
    throw new GithubApiError("GitHub API 仍在限流，未重复请求。配额预计 "+new Date(blockedUntil).toISOString()+" 重置。",403);
  }
  const sleep = options.sleepImpl ?? defaultSleep;
  const timeoutMs = clampInt(options.timeoutMs, DEFAULT_TIMEOUT_MS, 500, 60_000);
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": USER_AGENT,
  };
  if (options.token) headers.authorization = `Bearer ${options.token}`;

  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const { response } = await fetchWithSafeRedirects(url, {
        method: "GET",
        headers,
        timeoutMs,
        providerLabel: "GitHub",
        fetchImpl: doFetch,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      });
      const rateRemainingRaw = response.headers.get("x-ratelimit-remaining")?.trim() ?? "";
      const rateLimitRaw = response.headers.get("x-ratelimit-limit")?.trim() ?? "";
      const rateRemaining =
        rateRemainingRaw !== "" && Number.isFinite(Number(rateRemainingRaw))
          ? Number(rateRemainingRaw)
          : undefined;
      const rateLimit =
        rateLimitRaw !== "" && Number.isFinite(Number(rateLimitRaw)) ? Number(rateLimitRaw) : undefined;

      if(anonymous && rateRemaining===0 && response.headers.get("x-ratelimit-resource")==="core"){
        const until=Number(response.headers.get("x-ratelimit-reset"))*1000;
        const now=Date.now();
        if(until>now && until<=now+3600000)anonymousReset.set(doFetch,until);
      }
      if (response.ok) {
        try {
          const data = (await response.json()) as T;
          return { data, rateRemaining, rateLimit };
        } catch {
          throw new GithubApiError(`GitHub 返回了无法解析的 JSON（HTTP ${response.status}）`, response.status);
        }
      }

      // Transient server errors: retry with bounded backoff.
      if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }

      if (response.status === 401) {
        throw new GithubApiError("GitHub Token 无效或已过期：请在「插件 → GitHub 仓库动态」检查 Token。", 401);
      }
      if (response.status === 403 && rateRemaining === 0) {
        const reset = formatRateLimitReset(response.headers.get("x-ratelimit-reset"));
        throw new GithubApiError(
          `GitHub API 触发限流${reset}：建议在「插件 → GitHub 仓库动态」配置 Personal Access Token 提升配额。`,
          403,
        );
      }
      if (response.status === 429) {
        const header=response.headers.get("retry-after")?.trim();
        const seconds=header && /^\d+$/.test(header)?Number(header):header?Math.ceil((Date.parse(header)-Date.now())/1000):1;
        if (!Number.isFinite(seconds)||seconds>5)throw new GithubApiError("GitHub API 请求过于频繁（HTTP 429），请等候服务端指定的重试时间。",429);
        const retryAfter = Math.max(1,seconds);
        if (attempt < MAX_RETRIES) {
          await sleep(retryAfter * 1000);
          continue;
        }
        throw new GithubApiError("GitHub API 请求过于频繁（HTTP 429），请稍后重试或配置 Token。", 429);
      }
      if (response.status === 404) {
        const target = options.repoLabel ? `仓库 ${options.repoLabel}` : "目标资源";
        throw new GithubApiError(
          `GitHub 找不到${target}（HTTP 404）；若是私有仓库请配置具有 repo 读权限的 Token。`,
          404,
        );
      }
      let apiMsg = "";
      try {
        const payload = asRecord(await response.json());
        apiMsg = str(payload?.message);
      } catch {
        // ignore non-JSON error body
      }
      throw new GithubApiError(
        `GitHub API 请求失败（HTTP ${response.status}${apiMsg ? `：${apiMsg}` : ""}）`,
        response.status,
      );
    } catch (error) {
      if (error instanceof GithubApiError || error instanceof SafeFetchError) throw error;
      lastError = error;
      if (attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }
    }
  }
  const msg = lastError instanceof Error ? lastError.message : String(lastError ?? "network error");
  throw new GithubApiError(`连接 GitHub 失败：${msg}`);
}

export function normalizeReleases(raw: unknown, options: { includePrereleases?: boolean; limit?: number } = {}): GithubRelease[] {
  if (!Array.isArray(raw)) return [];
  const limit = clampInt(options.limit, 10, 1, 30);
  const out: GithubRelease[] = [];
  for (const entry of raw) {
    const item = asRecord(entry);
    if (!item) continue;
    const draft = Boolean(item.draft);
    const prerelease = Boolean(item.prerelease);
    if (draft) continue;
    if (prerelease && !options.includePrereleases) continue;
    const tagName = str(item.tag_name);
    const htmlUrl = safeHttpUrl(item.html_url);
    const id = typeof item.id === "number" || typeof item.id === "string" ? item.id : tagName;
    if (!id && !tagName) continue;
    const author = str(asRecord(item.author)?.login) || undefined;
    const publishedAt = str(item.published_at) || str(item.created_at) || undefined;
    out.push({
      id,
      tagName: tagName || String(id),
      name: str(item.name) || tagName || String(id),
      body: str(item.body),
      htmlUrl,
      ...(!str(item.published_at)&&str(item.created_at)?{creationFallback:true}:{}),
      ...(typeof item.prerelease!=="boolean"?{unknownTrack:true}:{}),
      publishedAt: publishedAt && Number.isFinite(Date.parse(publishedAt)) ? new Date(publishedAt).toISOString() : undefined,
      prerelease,
      draft,
      author,
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function normalizeIssuesOrPrs(
  raw: unknown,
  options: { kind: "issues" | "pulls"; limit?: number },
): GithubIssueOrPr[] {
  if (!Array.isArray(raw)) return [];
  const limit = clampInt(options.limit, 10, 1, 30);
  const out: GithubIssueOrPr[] = [];
  for (const entry of raw) {
    const item = asRecord(entry);
    if (!item) continue;
    const number = Number(item.number);
    if (!Number.isFinite(number) || number <= 0) continue;
    const hasPrStub = Boolean(item.pull_request);
    // GitHub's /issues endpoint returns pull requests too; filter them out for kind="issues".
    if (options.kind === "issues" && hasPrStub) continue;
    const labels = Array.isArray(item.labels)
      ? item.labels
          .map((label) => (typeof label === "string" ? label.trim() : str(asRecord(label)?.name)))
          .filter(Boolean)
      : [];
    const createdAt = str(item.created_at);
    const updatedAt = str(item.updated_at);
    out.push({
      number: Math.floor(number),
      isPullRequest: options.kind === "pulls" || hasPrStub,
      title: str(item.title) || `#${Math.floor(number)}`,
      body: str(item.body),
      state: str(item.state) || "open",
      htmlUrl: safeHttpUrl(item.html_url),
      createdAt: createdAt && Number.isFinite(Date.parse(createdAt)) ? new Date(createdAt).toISOString() : undefined,
      updatedAt: updatedAt && Number.isFinite(Date.parse(updatedAt)) ? new Date(updatedAt).toISOString() : undefined,
      author: str(asRecord(item.user)?.login) || undefined,
      labels,
      draft: typeof item.draft === "boolean" ? item.draft : undefined,
      comments: clampInt(item.comments, 0, 0, 1_000_000),
    });
    if (out.length >= limit) break;
  }
  return out;
}

function releaseToItem(slug: string, release: GithubRelease): SourceItem {
  const titleCore =
    release.name && release.name !== release.tagName
      ? `${release.tagName} — ${release.name}`
      : release.tagName;
  const meta = [
    release.author ? `发布者: @${release.author}` : "",
    release.prerelease ? "预发布 (prerelease)" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const body = release.body.replace(/\r\n/g, "\n").slice(0, 3_500);
  const abstract = [meta, body].filter(Boolean).join("\n\n") || undefined;
  return {
    externalId: `gh:release:${slug}#${release.id}`,
    title: `[Release] ${slug} ${titleCore}`.slice(0, 200),
    url: release.htmlUrl,
    abstract,
    publishedAt: release.publishedAt,
  };
}

function issueToItem(slug: string, item: GithubIssueOrPr): SourceItem {
  const tag = item.isPullRequest ? "PR" : "Issue";
  const prefix = item.isPullRequest ? "pr" : "issue";
  const meta = [
    `状态: ${item.state}${item.draft ? " (draft)" : ""}`,
    item.author ? `作者: @${item.author}` : "",
    item.labels.length ? `标签: ${item.labels.join(", ")}` : "",
    item.comments > 0 ? `评论: ${item.comments}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const body = item.body.replace(/\r\n/g, "\n").slice(0, 3_500);
  const abstract = [meta, body].filter(Boolean).join("\n\n") || undefined;
  return {
    externalId: `gh:${prefix}:${slug}#${item.number}`,
    title: `[${tag} #${item.number}] ${slug}: ${item.title}`.slice(0, 200),
    url: item.htmlUrl,
    abstract,
    publishedAt: item.createdAt ?? item.updatedAt,
  };
}

export async function fetchGithubReleases(
  repoRaw: unknown,
  options: GithubFetchOptions & { limit?: number; includePrereleases?: boolean } = {},
): Promise<{ slug: string; releases: GithubRelease[] }> {
  const parsed = parseGithubRepo(repoRaw);
  if (!parsed) throw new GithubApiError("仓库格式无效：请填写 owner/repo（例如 openai/openai-node）或 GitHub 仓库链接。");
  const limit = clampInt(options.limit, 10, 1, 30);
  const perPage = Math.min(50, Math.max(limit * 2, 10));
  const { data } = await githubRequestJson<unknown>(
    `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/releases?per_page=${perPage}`,
    { ...options, repoLabel: parsed.slug },
  );
  return {
    slug: parsed.slug,
    releases: normalizeReleases(data, { includePrereleases: options.includePrereleases, limit }),
  };
}

export async function fetchGithubIssuesOrPrs(
  repoRaw: unknown,
  options: GithubFetchOptions & {
    kind: "issues" | "pulls";
    state?: "open" | "closed" | "all";
    labels?: string;
    limit?: number;
  },
): Promise<{ slug: string; items: GithubIssueOrPr[] }> {
  const parsed = parseGithubRepo(repoRaw);
  if (!parsed) throw new GithubApiError("仓库格式无效：请填写 owner/repo（例如 openai/openai-node）或 GitHub 仓库链接。");
  const limit = clampInt(options.limit, 10, 1, 30);
  const state = options.state === "closed" || options.state === "all" ? options.state : "open";
  const params = new URLSearchParams({
    state,
    sort: "updated",
    direction: "desc",
    per_page: String(Math.min(50, options.kind === "issues" ? Math.max(limit * 2, 15) : limit)),
  });
  const labels = str(options.labels);
  if (options.kind === "issues" && labels) params.set("labels", labels);
  const resource = options.kind === "pulls" ? "pulls" : "issues";
  const { data } = await githubRequestJson<unknown>(
    `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/${resource}?${params.toString()}`,
    { ...options, repoLabel: parsed.slug },
  );
  return {
    slug: parsed.slug,
    items: normalizeIssuesOrPrs(data, { kind: options.kind, limit }),
  };
}

export async function fetchGithubSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<GithubFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<SourceItem[]> {
  const parsed = parseGithubRepo(source.config.repo);
  if (!parsed) throw new GithubApiError("GitHub 来源缺少有效的仓库名（owner/repo）。");
  const kind = normalizeGithubKind(source.config.kind);
  const maxItems = clampInt(source.config.maxItems, 10, 1, 30);
  const includePrereleases = Boolean(source.config.includePrereleases);
  const labels = str(source.config.labels) || undefined;
  const reqOpts: GithubFetchOptions = {
    ...options,
    apiBaseUrl: normalizeApiBase(pluginConfig.apiBaseUrl),
    token: resolveToken(pluginConfig),
  };

  if (kind === "releases") {
    const { slug, releases } = await fetchGithubReleases(parsed.slug, {
      ...reqOpts,
      limit: maxItems,
      includePrereleases,
    });
    return releases.map((release) => releaseToItem(slug, release));
  }
  if (kind === "issues" || kind === "pulls") {
    const { slug, items } = await fetchGithubIssuesOrPrs(parsed.slug, {
      ...reqOpts,
      kind,
      state: "open",
      labels,
      limit: maxItems,
    });
    return items.map((item) => issueToItem(slug, item));
  }

  // kind === "all": merge Releases + Issues + PRs newest-first.
  const perKind = Math.max(3, Math.ceil(maxItems / 2));
  const [rel, iss, prs] = await Promise.all([
    fetchGithubReleases(parsed.slug, { ...reqOpts, limit: perKind, includePrereleases }),
    fetchGithubIssuesOrPrs(parsed.slug, { ...reqOpts, kind: "issues", state: "open", labels, limit: perKind }),
    fetchGithubIssuesOrPrs(parsed.slug, { ...reqOpts, kind: "pulls", state: "open", limit: perKind }),
  ]);
  const merged = [
    ...rel.releases.map((r) => releaseToItem(parsed.slug, r)),
    ...iss.items.map((i) => issueToItem(parsed.slug, i)),
    ...prs.items.map((p) => issueToItem(parsed.slug, p)),
  ];
  merged.sort((left, right) => {
    const lt = left.publishedAt ? Date.parse(left.publishedAt) : 0;
    const rt = right.publishedAt ? Date.parse(right.publishedAt) : 0;
    return (Number.isFinite(rt) ? rt : 0) - (Number.isFinite(lt) ? lt : 0);
  });
  return merged.slice(0, maxItems);
}

export async function testGithubConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<GithubFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<PluginTestResult> {
  const apiBaseUrl = normalizeApiBase(context.config.apiBaseUrl);
  const token = resolveToken(context.config);
  const reqOpts: GithubFetchOptions = { ...options, apiBaseUrl, token };

  try {
    if (token) {
      const { data, rateRemaining, rateLimit } = await githubRequestJson<Record<string, unknown>>("/user", reqOpts);
      const login = str(data?.login);
      const quota =
        rateRemaining !== undefined && rateLimit !== undefined ? `（剩余配额 ${rateRemaining}/${rateLimit}）` : "";
      return {
        ok: true,
        message: login ? `已连接 GitHub（账号 @${login}）${quota}` : `已连接 GitHub${quota}`,
        detail: { login: login || undefined, rateRemaining, rateLimit },
      };
    }

    const repo = resolveGithubRepo(context);
    if (repo) {
      const { data, rateRemaining, rateLimit } = await githubRequestJson<Record<string, unknown>>(
        `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`,
        { ...reqOpts, repoLabel: repo.slug },
      );
      const stars = Number(data?.stargazers_count);
      const starText = Number.isFinite(stars) ? ` · ★ ${stars}` : "";
      const quota =
        rateRemaining !== undefined && rateLimit !== undefined ? `（匿名配额 ${rateRemaining}/${rateLimit}）` : "";
      return {
        ok: true,
        message: `仓库 ${repo.slug} 可访问${starText}${quota}`,
        detail: { repo: repo.slug, stars: Number.isFinite(stars) ? stars : undefined, rateRemaining, rateLimit },
      };
    }

    const { data } = await githubRequestJson<{ resources?: { core?: { remaining?: number; limit?: number } } }>(
      "/rate_limit",
      reqOpts,
    );
    const core = data?.resources?.core;
    const quota =
      core && Number.isFinite(core.remaining) && Number.isFinite(core.limit)
        ? `（匿名剩余配额 ${core.remaining}/${core.limit}，配置 Token 可提升至 5000/小时）`
        : "";
    return {
      ok: true,
      message: `GitHub API 连接正常${quota}`,
      detail: { remaining: core?.remaining, limit: core?.limit },
    };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function formatReleaseLine(release: GithubRelease,bodyLimit:number): string {
  const when = release.publishedAt&&!release.creationFallback ? release.publishedAt.slice(0, 10) : "日期未知";
  const label=release.unknownTrack?" [类型未知]":release.prerelease?" [prerelease]":"";
  const title=release.name&&release.name!==release.tagName?`${release.tagName} (${release.name})`:release.tagName;
  const head = `- ${title.replace(/[\r\n]+/g," ")} [${when}]${label}`;
  // Flatten untrusted Markdown so a body cannot inject another release
  // header. Keep multiple changes for focused lookups and flag truncation.
  const body=bodyLimit>0?release.body.replace(/\s+/g," ").trim():"";
  const snippet=body?"  "+(body.length>bodyLimit?
    body.slice(0,bodyLimit).replace(/[\uD800-\uDBFF]$/,"")+"… [发布说明截断]":body):"";
  return [head, snippet, release.htmlUrl ? `  ${release.htmlUrl}` : ""].filter(Boolean).join("\n");
}

export async function queryGithubReleases(repo:string,args:Record<string,unknown>,request:ReleaseRequest|undefined,
                                         options:GithubFetchOptions,asOf?:Date,metadataOnly=false) {
  const limit=clampInt(args.limit,request?.latestStable?1:5,1,20);
  const explicit=typeof args.includePrereleases==="boolean";
  const inferred=args.includePrereleases===undefined&&request?.mixed===true;
  const includePrereleases=args.includePrereleases===true||inferred;
  const {slug,releases}=await fetchGithubReleases(repo,{...options,limit,includePrereleases});
  const {sample,summary}=describeSample(releases,limit,explicit?"argument":inferred?"request":"default",
    includePrereleases,request?.days,asOf??new Date());
  const bodyLimit=metadataOnly?0:Math.min(3600,Math.floor(5400/Math.max(1,releases.length)));
  const scope=request?.latestStable?"当前问题只问最新正式版。对照发布时间和类型选取目标版本，其余返回项仅供筛选。":"";
  return {sample,latest:!includePrereleases&&releases.every(r=>!r.unknownTrack&&!r.prerelease&&!r.creationFallback&&r.publishedAt)?
    releases.slice().sort((a,b)=>Date.parse(b.publishedAt!)-Date.parse(a.publishedAt!))[0]:undefined,
    text:[`仓库 ${slug} ${summary}`,scope,...releases.map(r=>formatReleaseLine(r,bodyLimit))].filter(Boolean).join("\n")};
}

function formatIssueLine(item: GithubIssueOrPr): string {
  const kind = item.isPullRequest ? "PR" : "Issue";
  const when = (item.updatedAt ?? item.createdAt)?.slice(0, 10) ?? "";
  const tags = item.labels.length ? ` [${item.labels.join(", ")}]` : "";
  const head = `- ${kind} #${item.number} (${item.state}${item.draft ? ", draft" : ""}) ${item.title}${tags}${when ? ` · ${when}` : ""}`;
  return [head, item.htmlUrl ? `  ${item.htmlUrl}` : ""].filter(Boolean).join("\n");
}

function toolOk(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: false };
}

function toolFail(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: true };
}

export const githubPlugin: PluginManifest = {
  id: "github",
  name: "GitHub 仓库动态",
  description: "关注公开或私有 GitHub 仓库的 Releases、Issues 与 Pull Requests，掌握上游版本发布与重要改动。",
  icon: "🐙",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "第一时间追踪关键开源项目的版本发布（Release Notes）、高优 Issue 与 PR 动态。",
  setupHint: "公开仓库免配置即可使用；配置 Personal Access Token 可提升限额至 5000 次/小时并支持私有仓库。",
  fields: [
    {
      key: "token",
      label: "Personal Access Token（可选）",
      type: "password",
      secret: true,
      placeholder: "ghp_... 或 github_pat_...",
      hint: "仅保存在本地 config.json，不返回前端；留空则使用公开限额（或 GITHUB_TOKEN 环境变量）。",
    },
    {
      key: "defaultRepo",
      label: "默认仓库（可选）",
      type: "text",
      placeholder: "owner/repo",
      hint: "在对话里直接问「最近发了什么版本」时默认查询该仓库；不填则自动使用已添加的第一个 GitHub 来源。",
    },
    {
      key: "apiBaseUrl",
      label: "API 地址（可选）",
      type: "url",
      default: DEFAULT_GITHUB_API_BASE,
      placeholder: DEFAULT_GITHUB_API_BASE,
      hint: "默认 GitHub 官方接口；GitHub Enterprise 可改为企业 API 地址。",
    },
  ],
  source: {
    types: ["github"],
    label: "GitHub 仓库",
    description: "按仓库轮询 Releases、Issues 或 Pull Requests。",
    observe: "poll",
    sourceFields: [
      {
        key: "repo",
        label: "仓库（owner/repo）",
        type: "text",
        required: true,
        placeholder: "vercel/next.js 或 https://github.com/vercel/next.js",
        hint: "支持直接粘贴 GitHub 仓库链接。",
      },
      {
        key: "kind",
        label: "关注类型",
        type: "select",
        default: "releases",
        options: [
          { value: "releases", label: "版本发布（Releases）" },
          { value: "issues", label: "Issues" },
          { value: "pulls", label: "Pull Requests" },
          { value: "all", label: "全部动态（Releases + Issues + PR）" },
        ],
      },
      {
        key: "labels",
        label: "标签过滤（仅 Issues，可选）",
        type: "text",
        placeholder: "bug,breaking-change",
        hint: "多个标签用英文逗号分隔。",
      },
      {
        key: "includePrereleases",
        label: "包含预发布版本（prerelease）",
        type: "boolean",
        default: false,
      },
      {
        key: "maxItems",
        label: "单次最多抓取条数",
        type: "number",
        default: 10,
        min: 1,
        max: 30,
      },
    ],
    fetch: ({ source, config }) => fetchGithubSourceItems(source, config),
  },
  tools: [
    {
      name: "github_repo_releases",
      keywords: "版本发布 仓库动态 release",
      label: "查仓库版本发布",
      description: "Fetch GitHub releases (tag, date, changelog snippet, URL). For the latest stable release only, use limit=1 and includePrereleases=false. Distinguish release notes from your proposed tests.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          repo: { type: "string", description: "owner/repo or GitHub repository URL (optional if defaultRepo or a github source is configured)" },
          limit: { type: "number", description: "Max releases to return (1-20, default 5)" },
          includePrereleases: { type: "boolean", description: "Include prereleases (default false)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const target = resolveGithubRepo(context, args.repo);
        if (!target) {
          return toolFail("需要 repo（格式 owner/repo），或在「插件 → GitHub 仓库动态」里设置默认仓库 / 添加 GitHub 来源。");
        }
        const { sample, text,latest } = await queryGithubReleases(target.slug, args, context.githubReleases, {
          apiBaseUrl: normalizeApiBase(context.config.apiBaseUrl),
          token: resolveToken(context.config),
        },undefined,context.releaseMetadataOnly);
        context.onReleaseSample?.(sample);
        if(latest?.tagName&&context.onObservation){
          context.onObservation({kind:"version",scope:target.slug,items:[{key:"stable",value:latest.tagName,stamp:latest.publishedAt,link:latest.htmlUrl}]});
          return toolOk(text+"\n本页最新正式版 "+latest.tagName+" 发布于 "+latest.publishedAt+" "+latest.htmlUrl);
        }
        return toolOk(text);
      },
    },
    {
      name: "github_repo_issues",
      label: "查仓库 Issues / PR",
      description: "Fetch recent issues or pull requests for a GitHub repository, optionally filtered by state and labels.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          repo: { type: "string", description: "owner/repo or GitHub repository URL (optional if defaultRepo or a github source is configured)" },
          kind: { type: "string", enum: ["issues", "pulls"], description: "issues or pulls (default issues)" },
          state: { type: "string", enum: ["open", "closed", "all"], description: "open, closed or all (default open)" },
          labels: { type: "string", description: "Comma-separated label names (issues only)" },
          limit: { type: "number", description: "Max items to return (1-20, default 10)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const target = resolveGithubRepo(context, args.repo);
        if (!target) {
          return toolFail("需要 repo（格式 owner/repo），或在「插件 → GitHub 仓库动态」里设置默认仓库 / 添加 GitHub 来源。");
        }
        const kind = str(args.kind).toLowerCase() === "pulls" ? "pulls" : "issues";
        const stateRaw = str(args.state).toLowerCase();
        const state = stateRaw === "closed" || stateRaw === "all" ? stateRaw : "open";
        const { slug, items } = await fetchGithubIssuesOrPrs(target.slug, {
          apiBaseUrl: normalizeApiBase(context.config.apiBaseUrl),
          token: resolveToken(context.config),
          kind,
          state,
          labels: str(args.labels) || undefined,
          limit: clampInt(args.limit, 10, 1, 20),
        });
        const label = kind === "pulls" ? "Pull Requests" : "Issues";
        if (!items.length) return toolOk(`仓库 ${slug} 暂无匹配的 ${label}（state=${state}）。`);
        return toolOk(`仓库 ${slug} 最近 ${items.length} 条 ${label}：\n${items.map(formatIssueLine).join("\n")}`);
      },
    },
  ],
  workerInstructions:
    "【GitHub 仓库动态插件】\n" +
    "- 重点提炼版本破坏性变更（Breaking Changes）、安全修复、新特性或关键 Issue/PR 进展。\n" +
    "- 需要查看更早版本或相关讨论时，可调用 github_repo_releases / github_repo_issues；不要编造未出现的版本号或 PR 编号。",
  chatHint: "可追踪并查询 GitHub 仓库的 Releases、Issues 与 Pull Requests。",
  test: (context) => testGithubConnection(context),
};
