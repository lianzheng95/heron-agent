import type { Source, SourceItem } from "../../types.js";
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
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";

export const DEFAULT_NPM_REGISTRY_BASE = "https://registry.npmjs.org";
export const DEFAULT_PYPI_API_BASE = "https://pypi.org";
export const DEFAULT_OSV_API_BASE = "https://api.osv.dev";

export type PackageEcosystem = "npm" | "pypi";
export type OsvEcosystem = "npm" | "PyPI";

export interface NpmPypiFetchOptions {
  includePublishTime?: boolean;
  npmRegistryBase?: string;
  pypiApiBase?: string;
  osvApiBase?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface PackageMetadata {
  ecosystem: PackageEcosystem;
  name: string;
  version: string;
  description: string;
  homepage: string;
  license?: string;
  publishedAt?: string;
}

export interface PackageVulnerability {
  id: string;
  aliases: string[];
  summary: string;
  severity?: string;
  fixedVersions: string[];
  url: string;
  publishedAt?: string;
}

/**
 * Validate an npm package name (supports scoped `@scope/name` and unscoped `name`).
 * Rejects path traversal (`..`), leading `.` / `_`, spaces, and unsafe characters.
 */
export function parseNpmPackageName(raw: unknown): string | undefined {
  const text = str(raw);
  if (!text || text.length > 214) return undefined;
  if (text.includes("..") || text.includes("\\") || text.includes("?") || text.includes("#")) return undefined;
  if (!/^(?:@[A-Za-z0-9][A-Za-z0-9._-]{0,100}\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,213}$/.test(text)) {
    return undefined;
  }
  return text;
}

/**
 * Validate a PyPI package name (`/^[A-Za-z0-9._-]{1,120}$/`), rejecting path traversal.
 */
export function parsePypiPackageName(raw: unknown): string | undefined {
  const text = str(raw);
  if (!text || text === "." || text === ".." || text.includes("..")) return undefined;
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(text)) return undefined;
  return text;
}

export function normalizeEcosystem(raw: unknown): PackageEcosystem {
  return str(raw).toLowerCase() === "pypi" ? "pypi" : "npm";
}

export function toOsvEcosystem(ecosystem: PackageEcosystem): OsvEcosystem {
  return ecosystem === "pypi" ? "PyPI" : "npm";
}

export function parsePackageList(raw: unknown, ecosystem: PackageEcosystem): string[] {
  const tokens = Array.isArray(raw)
    ? raw.map((x) => str(x))
    : str(raw)
        .split(/[,，、;\s]+/)
        .map((x) => x.trim());
  const validator = ecosystem === "pypi" ? parsePypiPackageName : parseNpmPackageName;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const parsed = validator(token);
    if (!parsed) continue;
    const key = parsed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(parsed);
    if (out.length >= 10) break;
  }
  return out;
}

function normalizeIsoTimestamp(raw: unknown): string | undefined {
  const text = str(raw);
  if (!text) return undefined;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function extractNpmRepoUrl(repo: unknown): string {
  const raw = typeof repo === "string" ? repo : str(asRecord(repo)?.url);
  if (!raw) return "";
  const cleaned = raw
    .trim()
    .replace(/^git\+/, "")
    .replace(/^git:\/\//i, "https://")
    .replace(/^ssh:\/\/git@github\.com\//i, "https://github.com/")
    .replace(/\.git$/i, "");
  return /^https?:\/\//i.test(cleaned) ? cleaned : "";
}

function extractNpmLicense(license: unknown): string | undefined {
  if (typeof license === "string") return license.trim() || undefined;
  const rec = asRecord(license);
  if (rec) return str(rec.type) || str(rec.name) || undefined;
  return undefined;
}

export function normalizeNpmPackagePayload(raw: unknown, fallbackName: string): PackageMetadata {
  const root = asRecord(raw);
  if (!root) {
    throw new PluginHttpError(`npm Registry 返回的包数据格式无效（${fallbackName}）。`);
  }

  // Handle both `/<pkg>/latest` (version doc) and full packument (`dist-tags.latest` + `versions`).
  let doc = root;
  let publishedAt: string | undefined;
  const distTags = asRecord(root["dist-tags"]);
  const versions = asRecord(root.versions);
  const timeMap = asRecord(root.time);

  if (distTags && versions) {
    const latestVer = str(distTags.latest);
    const latestDoc = latestVer ? asRecord(versions[latestVer]) : undefined;
    if (latestDoc) {
      doc = latestDoc;
      publishedAt = normalizeIsoTimestamp(timeMap?.[latestVer]);
    }
  } else {
    publishedAt =
      normalizeIsoTimestamp(root.time) ??
      normalizeIsoTimestamp(root.date) ??
      normalizeIsoTimestamp(root.publishedAt);
  }

  const name = str(doc.name) || str(root.name) || fallbackName;
  const version = str(doc.version) || str(distTags?.latest);
  if (!version) {
    throw new PluginHttpError(`npm 包 ${name} 缺少有效的版本号。`);
  }

  const fallbackUrl = `https://www.npmjs.com/package/${name}`;
  const homepage = safeHttpUrl(doc.homepage ?? root.homepage, "") || extractNpmRepoUrl(doc.repository ?? root.repository) || fallbackUrl;

  return {
    ecosystem: "npm",
    name,
    version,
    description: str(doc.description) || str(root.description),
    homepage,
    license: extractNpmLicense(doc.license ?? root.license),
    publishedAt,
  };
}

export function normalizePypiPackagePayload(raw: unknown, fallbackName: string): PackageMetadata {
  const root = asRecord(raw);
  const info = asRecord(root?.info);
  if (!root || !info) {
    throw new PluginHttpError(`PyPI 返回的包数据格式无效（${fallbackName}）。`);
  }

  const name = str(info.name) || fallbackName;
  const version = str(info.version);
  if (!version) {
    throw new PluginHttpError(`PyPI 包 ${name} 缺少有效的版本号。`);
  }

  const projectUrls = asRecord(info.project_urls);
  const fallbackUrl = `https://pypi.org/project/${encodeURIComponent(name)}/`;
  const homepage =
    safeHttpUrl(info.home_page, "") ||
    safeHttpUrl(projectUrls?.Homepage ?? projectUrls?.homepage ?? projectUrls?.Source ?? projectUrls?.Repository, "") ||
    safeHttpUrl(info.package_url ?? info.project_url, fallbackUrl);

  let publishedAt: string | undefined;
  const urls = Array.isArray(root.urls) ? root.urls : [];
  for (const entry of urls) {
    const rec = asRecord(entry);
    const ts = normalizeIsoTimestamp(rec?.upload_time_iso_8601 ?? rec?.upload_time);
    if (ts && (!publishedAt || ts > publishedAt)) {
      publishedAt = ts;
    }
  }
  if (!publishedAt) {
    const releases = asRecord(root.releases);
    const verFiles = Array.isArray(releases?.[version]) ? (releases?.[version] as unknown[]) : [];
    for (const entry of verFiles) {
      const rec = asRecord(entry);
      const ts = normalizeIsoTimestamp(rec?.upload_time_iso_8601 ?? rec?.upload_time);
      if (ts && (!publishedAt || ts > publishedAt)) {
        publishedAt = ts;
      }
    }
  }

  const licenseRaw = str(info.license);
  const license = licenseRaw && licenseRaw.length <= 80 ? licenseRaw : undefined;

  return {
    ecosystem: "pypi",
    name,
    version,
    description: str(info.summary),
    homepage,
    license,
    publishedAt,
  };
}

export function normalizeOsvVulns(raw: unknown): PackageVulnerability[] {
  const root = asRecord(raw);
  const rows = Array.isArray(root?.vulns) ? root.vulns : [];
  const out: PackageVulnerability[] = [];
  const seen = new Set<string>();

  for (const entry of rows) {
    const v = asRecord(entry);
    if (!v) continue;
    const id = str(v.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const aliases = Array.isArray(v.aliases)
      ? v.aliases.map((a) => str(a)).filter((a) => a && a !== id)
      : [];

    const dbSpec = asRecord(v.database_specific);
    let severity = str(dbSpec?.severity).toUpperCase() || undefined;
    if (!severity && Array.isArray(v.severity)) {
      const firstSev = asRecord(v.severity[0]);
      const sevType = str(firstSev?.type);
      const sevScore = str(firstSev?.score);
      if (sevScore) severity = sevType ? `${sevType}:${sevScore}` : sevScore;
    }

    const fixedSet = new Set<string>();
    const affected = Array.isArray(v.affected) ? v.affected : [];
    for (const aff of affected) {
      const affRec = asRecord(aff);
      const ranges = Array.isArray(affRec?.ranges) ? affRec.ranges : [];
      for (const r of ranges) {
        const rangeRec = asRecord(r);
        const events = Array.isArray(rangeRec?.events) ? rangeRec.events : [];
        for (const ev of events) {
          const fixed = str(asRecord(ev)?.fixed);
          if (fixed) fixedSet.add(fixed);
        }
      }
    }

    let url = `https://osv.dev/vulnerability/${encodeURIComponent(id)}`;
    if (Array.isArray(v.references)) {
      const advisoryRef = v.references.find((ref) => {
        const rec = asRecord(ref);
        return str(rec?.type).toUpperCase() === "ADVISORY" && /^https?:\/\//i.test(str(rec?.url));
      });
      const firstRef = advisoryRef ?? v.references.find((ref) => /^https?:\/\//i.test(str(asRecord(ref)?.url)));
      const refUrl = str(asRecord(firstRef)?.url);
      if (refUrl) url = refUrl;
    }

    const summary = str(v.summary) || str(v.details).replace(/\s+/g, " ").slice(0, 260) || "未提供漏洞摘要";

    out.push({
      id,
      aliases,
      summary,
      severity,
      fixedVersions: [...fixedSet],
      url,
      publishedAt: normalizeIsoTimestamp(v.published) ?? normalizeIsoTimestamp(v.modified),
    });
  }

  return out;
}

export async function fetchNpmPackage(
  nameRaw: unknown,
  options: NpmPypiFetchOptions = {},
): Promise<PackageMetadata> {
  const pkgName = parseNpmPackageName(nameRaw);
  if (!pkgName) {
    throw new PluginHttpError("无效的 npm 包名（支持如 typescript 或 @types/node，禁止路径穿越字符）。");
  }
  const base = normalizeBaseUrl(options.npmRegistryBase, DEFAULT_NPM_REGISTRY_BASE);
  // Scoped packages on npm registry use `/@scope/name/latest` (or encoded unscoped name).
  const encodedPath = pkgName.startsWith("@")
    ? `@${pkgName
        .slice(1)
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/")}`
    : encodeURIComponent(pkgName);
  const url = `${base}/${encodedPath}/latest`;

  const raw = await pluginRequestJson<unknown>(url, {
    providerLabel: "npm Registry",
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
  const meta=normalizeNpmPackagePayload(raw,pkgName);
  // The version endpoint often omits time. Match this exact release in the
  // same registry's time map, even if latest moves between requests.
  if(options.includePublishTime&&!meta.publishedAt){
    try {
      const doc=asRecord(await pluginRequestJson<unknown>(`${base}/${encodedPath}`,{
        providerLabel:"npm Registry",timeoutMs:options.timeoutMs,maxRetries:0,
        maxBytes:20*1024*1024,fetchImpl:options.fetchImpl,sleepImpl:options.sleepImpl,
        skipPublicUrlCheck:options.skipPublicUrlCheck
      }));
      if(doc&&str(doc.name)===pkgName&&meta.name===pkgName){
        const published=normalizeIsoTimestamp(asRecord(doc.time)?.[meta.version]);
        if(published)meta.publishedAt=published;
      }
    } catch {
      // Keep the initial metadata and disclose the missing date below.
    }
  }
  return meta;
}

export async function fetchPypiPackage(
  nameRaw: unknown,
  options: NpmPypiFetchOptions = {},
): Promise<PackageMetadata> {
  const pkgName = parsePypiPackageName(nameRaw);
  if (!pkgName) {
    throw new PluginHttpError("无效的 PyPI 包名（仅允许字母、数字、点、下划线和短横线）。");
  }
  const base = normalizeBaseUrl(options.pypiApiBase, DEFAULT_PYPI_API_BASE);
  const url = `${base}/pypi/${encodeURIComponent(pkgName)}/json`;

  const raw = await pluginRequestJson<unknown>(url, {
    providerLabel: "PyPI",
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
  return normalizePypiPackagePayload(raw, pkgName);
}

export async function queryOsvVulns(
  ecosystem: OsvEcosystem,
  pkgRaw: unknown,
  version?: string,
  options: NpmPypiFetchOptions = {},
): Promise<PackageVulnerability[]> {
  const pkg = ecosystem === "PyPI" ? parsePypiPackageName(pkgRaw) : parseNpmPackageName(pkgRaw);
  if (!pkg) {
    throw new PluginHttpError(`无效的 ${ecosystem} 包名。`);
  }
  const base = normalizeBaseUrl(options.osvApiBase, DEFAULT_OSV_API_BASE);
  const url = `${base}/v1/query`;
  const payload: Record<string, unknown> = {
    package: { name: pkg, ecosystem },
  };
  const cleanVer = str(version);
  if (cleanVer) payload.version = cleanVer;

  const raw = await pluginRequestJson<unknown>(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    providerLabel: "OSV 漏洞库",
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
  return normalizeOsvVulns(raw);
}

function packageToReleaseItem(pkg: PackageMetadata, vulnsCount: number): SourceItem {
  const ecoTag = pkg.ecosystem === "pypi" ? "PyPI" : "npm";
  const meta = [
    `生态: ${ecoTag}`,
    `最新版本: ${pkg.version}`,
    pkg.license ? `协议: ${pkg.license}` : "",
    vulnsCount > 0 ? `⚠️ 检测到 ${vulnsCount} 条已知漏洞` : "未发现当前版本 OSV 已知漏洞",
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    externalId: `pkg:${pkg.ecosystem}:${pkg.name}@${pkg.version}`,
    title: `[${ecoTag} 发布] ${pkg.name}@${pkg.version}`.slice(0, 200),
    url: pkg.homepage,
    abstract: [meta, pkg.description].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
    publishedAt: pkg.publishedAt,
  };
}

function vulnToSourceItem(pkg: PackageMetadata, vuln: PackageVulnerability): SourceItem {
  const ecoTag = pkg.ecosystem === "pypi" ? "PyPI" : "npm";
  const aliasText = vuln.aliases.length ? `（${vuln.aliases.slice(0, 3).join(", ")}）` : "";
  const sevTag = vuln.severity ? `[${vuln.severity}] ` : "";
  const meta = [
    `受影响包: ${pkg.name}@${pkg.version} (${ecoTag})`,
    `漏洞编号: ${vuln.id}${aliasText}`,
    vuln.severity ? `严重等级: ${vuln.severity}` : "",
    vuln.fixedVersions.length ? `修复版本: ${vuln.fixedVersions.join(", ")}` : "暂无明确修复版本记录",
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    externalId: `pkg:vuln:${pkg.ecosystem}:${pkg.name}:${vuln.id}`,
    title: `[漏洞预警] ${sevTag}${pkg.name}@${pkg.version} ${vuln.id}${aliasText}`.slice(0, 200),
    url: vuln.url,
    abstract: [meta, vuln.summary].filter(Boolean).join("\n\n").slice(0, 3_500),
    publishedAt: vuln.publishedAt,
  };
}

export async function fetchNpmPypiSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<NpmPypiFetchOptions, "npmRegistryBase" | "pypiApiBase" | "osvApiBase"> = {},
): Promise<SourceItem[]> {
  const ecosystem = normalizeEcosystem(source.config.ecosystem);
  const packages = parsePackageList(source.config.packages, ecosystem);
  if (!packages.length) {
    throw new PluginHttpError(`开源包监控来源缺少有效的 ${ecosystem === "pypi" ? "PyPI" : "npm"} 包名列表。`);
  }

  const checkVulns = source.config.checkVulns === undefined ? true : Boolean(source.config.checkVulns);
  const vulnsOnly = Boolean(source.config.vulnsOnly);
  const reqOpts: NpmPypiFetchOptions = {
    ...options,
    npmRegistryBase: str(pluginConfig.npmRegistryBase) || undefined,
    pypiApiBase: str(pluginConfig.pypiApiBase) || undefined,
    osvApiBase: str(pluginConfig.osvApiBase) || undefined,
  };

  const items: SourceItem[] = [];
  for (const pkgName of packages) {
    const meta =
      ecosystem === "pypi"
        ? await fetchPypiPackage(pkgName, reqOpts)
        : await fetchNpmPackage(pkgName, reqOpts);

    let vulns: PackageVulnerability[] = [];
    if (checkVulns || vulnsOnly) {
      vulns = await queryOsvVulns(toOsvEcosystem(ecosystem), meta.name, meta.version, reqOpts);
    }

    if (!vulnsOnly) {
      items.push(packageToReleaseItem(meta, vulns.length));
    }
    for (const vuln of vulns) {
      items.push(vulnToSourceItem(meta, vuln));
    }
  }

  return items;
}

export async function testNpmPypiConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<NpmPypiFetchOptions, "npmRegistryBase" | "pypiApiBase" | "osvApiBase"> = {},
): Promise<PluginTestResult> {
  try {
    const meta = await fetchNpmPackage("typescript", {
      ...options,
      npmRegistryBase: str(context.config.npmRegistryBase) || undefined,
    });
    return {
      ok: true,
      message: `npm Registry 连接正常：${meta.name} 最新版本为 ${meta.version}`,
      detail: { package: meta.name, version: meta.version, homepage: meta.homepage },
    };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function formatVulnLine(vuln: PackageVulnerability): string {
  const aliases = vuln.aliases.length ? ` (${vuln.aliases.join(", ")})` : "";
  const sev = vuln.severity ? `[${vuln.severity}] ` : "";
  const fixed = vuln.fixedVersions.length ? ` · 修复版本: ${vuln.fixedVersions.join(", ")}` : "";
  return `- ${sev}${vuln.id}${aliases}: ${vuln.summary}${fixed}\n  ${vuln.url}`;
}

export const npmPypiPlugin: PluginManifest = {
  id: "npm_pypi",
  name: "开源包与漏洞追踪（npm / PyPI）",
  description: "追踪 npm 与 PyPI 关键依赖包的最新版本号，并自动对照 OSV.dev 漏洞库预警已知 CVE / GHSA 安全风险。",
  icon: "📦",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "第一时间获知核心依赖发版与安全漏洞（CVE / GHSA），并给出可升级的修复版本。",
  setupHint: "免 API Key 开箱即用；支持自定义镜像或私有只读 Registry 地址。",
  fields: [
    {
      key: "npmRegistryBase",
      label: "npm Registry 地址（可选）",
      type: "url",
      default: DEFAULT_NPM_REGISTRY_BASE,
      placeholder: DEFAULT_NPM_REGISTRY_BASE,
      hint: "默认官方 https://registry.npmjs.org，可切换为国内镜像。",
    },
    {
      key: "pypiApiBase",
      label: "PyPI API 地址（可选）",
      type: "url",
      default: DEFAULT_PYPI_API_BASE,
      placeholder: DEFAULT_PYPI_API_BASE,
      hint: "默认官方 https://pypi.org。",
    },
    {
      key: "osvApiBase",
      label: "OSV 漏洞库 API 地址（可选）",
      type: "url",
      default: DEFAULT_OSV_API_BASE,
      placeholder: DEFAULT_OSV_API_BASE,
      hint: "默认 Google OSV.dev（https://api.osv.dev）。",
    },
  ],
  source: {
    types: ["npm_pypi"],
    label: "npm / PyPI 依赖与漏洞",
    description: "按包名列表轮询最新版本发布与 OSV 安全漏洞。",
    observe: "poll",
    sourceFields: [
      {
        key: "ecosystem",
        label: "包生态",
        type: "select",
        default: "npm",
        options: [
          { value: "npm", label: "npm (JavaScript / TypeScript)" },
          { value: "pypi", label: "PyPI (Python)" },
        ],
      },
      {
        key: "packages",
        label: "包名列表（逗号分隔，最多 10 个）",
        type: "text",
        required: true,
        placeholder: "例如 typescript, express, @types/node 或 fastapi, pydantic",
      },
      {
        key: "checkVulns",
        label: "同时检查 OSV 已知漏洞（CVE / GHSA）",
        type: "boolean",
        default: true,
      },
      {
        key: "vulnsOnly",
        label: "仅在发现安全漏洞时提醒（忽略常规发版）",
        type: "boolean",
        default: false,
      },
    ],
    fetch: ({ source, config }) => fetchNpmPypiSourceItems(source, config),
  },
  tools: [
    {
      name: "package_info",
      keywords: "npm pypi 包索引 软件包 包版本 依赖版本",
      label: "查开源包最新版本",
      description: "Look up the latest npm or PyPI release, description, license, homepage and publish time. This is metadata only. Vulnerability checks use the OSV lookup directly.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          ecosystem: { type: "string", enum: ["npm", "pypi"], description: "Package ecosystem: npm or pypi (default npm)" },
          name: { type: "string", description: "Package name (e.g. 'typescript', '@types/node', or 'fastapi')" },
          checkVulns: { type: "boolean", description: "Omit for package metadata, versions, project URLs or compatibility. Set true only if the user explicitly requests an additional advisory lookup (OSV.dev). Default false." },
        },
        required: ["name"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const ecosystem = normalizeEcosystem(args.ecosystem);
        const reqOpts: NpmPypiFetchOptions = {
          npmRegistryBase: str(context.config.npmRegistryBase) || undefined,
          pypiApiBase: str(context.config.pypiApiBase) || undefined,
          osvApiBase: str(context.config.osvApiBase) || undefined,
        };
        try {
          const meta =
            ecosystem === "pypi"
              ? await fetchPypiPackage(args.name, reqOpts)
              : await fetchNpmPackage(args.name, { ...reqOpts, includePublishTime:true });
          if(meta.publishedAt&&!args.checkVulns)context.onObservation?.({kind:"version",scope:ecosystem+":"+meta.name,
            items:[{key:meta.name,value:meta.version,stamp:meta.publishedAt}]});
          const lines = [
            `包名: ${meta.name} (${ecosystem === "pypi" ? "PyPI" : "npm"})`,
            `最新版本: ${meta.version}`,
            meta.publishedAt ? `发布时间: ${meta.publishedAt}` : "发布时间: 当前版本日期未核实",
            meta.license ? `许可证: ${meta.license}` : "",
            meta.description ? `简介: ${meta.description}` : "",
            `主页: ${meta.homepage}`,
          ].filter(Boolean);

          if (args.checkVulns) {
            const vulns = await queryOsvVulns(toOsvEcosystem(ecosystem), meta.name, meta.version, reqOpts);
            if (vulns.length) {
              lines.push("", `⚠️ OSV 漏洞（${vulns.length} 条）：`, ...vulns.slice(0, 10).map(formatVulnLine));
            } else {
              lines.push("", "OSV 漏洞检查：未发现该版本的已知漏洞。");
            }
          }
          return toolOk(lines.join("\n"));
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "package_vulns",
      label: "查开源包安全漏洞",
      description: "Use directly for known OSV.dev advisories (CVE/GHSA) affecting an npm or PyPI package. Supply the installed version when given, without looking up the latest version first.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          ecosystem: { type: "string", enum: ["npm", "pypi"], description: "Package ecosystem: npm or pypi (default npm)" },
          name: { type: "string", description: "Package name" },
          version: { type: "string", description: "Optional specific package version to check" },
          limit: { type: "number", description: "Max vulnerabilities to display (1-30, default 15)" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const ecosystem = normalizeEcosystem(args.ecosystem);
        const version = str(args.version) || undefined;
        const limit = clampInt(args.limit, 15, 1, 30);
        try {
          const vulns = await queryOsvVulns(toOsvEcosystem(ecosystem), args.name, version, {
            osvApiBase: str(context.config.osvApiBase) || undefined,
          });
          const label = `${str(args.name)}${version ? `@${version}` : ""} (${ecosystem === "pypi" ? "PyPI" : "npm"})`;
          const source=normalizeBaseUrl(context.config.osvApiBase,DEFAULT_OSV_API_BASE)===DEFAULT_OSV_API_BASE?
            "OSV 官方接口":"自定义 OSV 兼容接口";
          if(version&&vulns.length<=limit)context.onObservation?.({kind:"membership",scope:label,
            items:[{key:"scope",value:label},...vulns.map(v=>({key:v.id,value:"present"}))]});
          if (!vulns.length) return toolOk(`${source}：${label} 本次未查到匹配记录。`);
          const shown = vulns.slice(0, limit);
          return toolOk(
            `${source}：${label} 检测到 ${vulns.length} 条已知漏洞（展示前 ${shown.length} 条）：\n${shown.map(formatVulnLine).join("\n")}`,
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【开源包与漏洞追踪插件】\n" +
    "- 汇报新版本或漏洞预警时，务必给出确切的包名、版本号、CVE/GHSA 编号、严重等级及建议升级的修复版本。\n" +
    "- 可使用 package_info / package_vulns 核实依赖版本与安全状态，禁止编造漏洞编号或修复版本。",
  chatHint: "可查询 npm / PyPI 包最新版本与 OSV.dev 已知安全漏洞（CVE / GHSA）。",
  test: (context) => testNpmPypiConnection(context),
};
