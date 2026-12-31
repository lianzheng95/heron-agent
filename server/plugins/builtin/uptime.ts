import { createHash } from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import { SafeFetchError, assertPublicUrl } from "../../net.js";
import type { Source, SourceItem } from "../../types.js";
import {
  PluginHttpError,
  clampInt,
  defaultSleep,
  fetchWithSafeRedirects,
  localDayString,
  readBoundedResponseText,
  str,
  toolFail,
  toolOk,
} from "../http-kit.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import { USER_AGENT } from "../../version.js";

export const DEFAULT_UPTIME_TIMEOUT_MS = 10_000;
export const DEFAULT_CERT_WARN_DAYS = 14;
export const DEFAULT_MAX_LATENCY_MS = 5_000;

export interface TlsCertInfo {
  subject?: string;
  issuer?: string;
  validFrom?: string;
  validTo?: string;
  daysRemaining?: number;
  expired?: boolean;
  authorized?: boolean;
  authorizationError?: string;
  error?: string;
}

export interface UptimeProbeParams {
  url: string;
  expectedStatus?: number;
  expectedKeyword?: string;
  maxLatencyMs?: number;
  certWarnDays?: number;
}

export interface UptimeProbeOptions {
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  checkTlsCertImpl?: (url: URL, timeoutMs: number) => Promise<TlsCertInfo>;
  now?: Date;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface UptimeProbeResult {
  url: string;
  ok: boolean;
  status?: number;
  latencyMs: number;
  keywordMatched?: boolean;
  certDaysRemaining?: number;
  certIssuer?: string;
  certValidTo?: string;
  certError?: string;
  error?: string;
  issues: string[];
  certOnlyIssue: boolean;
  checkedAt: string;
}

/** Validate and normalize an HTTP(S) target URL for uptime monitoring. */
export function parseUptimeUrl(raw: unknown): URL | undefined {
  const text = str(raw);
  if (!text) return undefined;
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (!parsed.hostname) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

/** Reuse a configured site's thresholds only on an unambiguous URL match.
 * A redirect target or another path on the same host is a different check. */
export function immediateProbe(params: Record<string, unknown>, sources: Pick<Source,"type"|"config">[], fallbackDays: number) {
  const url = str(params.url);
  const key = parseUptimeUrl(url)?.href;
  const matches = key ? sources.filter(s => s.type === "uptime" && parseUptimeUrl(s.config.url)?.href === key) : [];
  const policy = matches.length === 1 ? matches[0].config : {};
  const status = params.expectedStatus ?? policy.expectedStatus;
  return {
    url,
    expectedStatus: status === 0 ? 0 : clampInt(status, 200, 100, 599),
    expectedKeyword: str(params.expectedKeyword ?? policy.expectedKeyword) || undefined,
    maxLatencyMs: clampInt(params.maxLatencyMs ?? policy.maxLatencyMs, DEFAULT_MAX_LATENCY_MS, 100, 60_000),
    certWarnDays: clampInt(params.certWarnDays ?? policy.certWarnDays, fallbackDays, 1, 90),
  };
}

/**
 * Inspect the TLS peer certificate of an HTTPS endpoint using `node:tls`.
 * Enforces SSRF check (`assertPublicUrl`) unless `skipPublicUrlCheck` is set in tests.
 */
export async function checkTlsCertificate(
  target: string | URL,
  options: { timeoutMs?: number; now?: Date; skipPublicUrlCheck?: boolean } = {},
): Promise<TlsCertInfo> {
  const parsed = target instanceof URL ? target : parseUptimeUrl(target);
  if (!parsed || parsed.protocol !== "https:") {
    return { error: "仅支持对 https:// 站点检查 TLS 证书。" };
  }
  if (!options.skipPublicUrlCheck) {
    await assertPublicUrl(parsed.toString());
  }

  const timeoutMs = clampInt(options.timeoutMs, DEFAULT_UPTIME_TIMEOUT_MS, 500, 30_000);
  const now = options.now && Number.isFinite(options.now.getTime()) ? options.now : new Date();
  const rawPort = parsed.port ? Number(parsed.port) : 443;
  const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 443;

  return new Promise<TlsCertInfo>((resolve) => {
    let settled = false;
    const finish = (info: TlsCertInfo) => {
      if (settled) return;
      settled = true;
      resolve(info);
    };

    let socket: tls.TLSSocket | undefined;
    const timer = setTimeout(() => {
      socket?.destroy();
      finish({ error: `TLS 握手超时（>${timeoutMs}ms）` });
    }, timeoutMs);

    try {
      const connectHost = parsed.hostname.replace(/^\[|\]$/g, "");
      const sniHost = net.isIP(connectHost) === 0 ? connectHost : undefined;
      socket = tls.connect(
        {
          host: connectHost,
          port,
          ...(sniHost ? { servername: sniHost } : {}),
          rejectUnauthorized: false,
        },
        () => {
          clearTimeout(timer);
          try {
            const peer = socket?.getPeerCertificate();
            const authorized = Boolean(socket?.authorized);
            const authorizationError = socket?.authorizationError ? String(socket.authorizationError) : undefined;
            socket?.end();
            if (!peer || !Object.keys(peer).length) {
              finish({ error: "未获取到服务器 TLS 证书。" });
              return;
            }
            const validToRaw = str(peer.valid_to);
            const validFromRaw = str(peer.valid_from);
            const validToMs = validToRaw ? Date.parse(validToRaw) : Number.NaN;
            const validFromMs = validFromRaw ? Date.parse(validFromRaw) : Number.NaN;
            const daysRemaining = Number.isFinite(validToMs)
              ? Math.floor((validToMs - now.getTime()) / 86_400_000)
              : undefined;
            const issuerObj = peer.issuer as Record<string, unknown> | undefined;
            const subjectObj = peer.subject as Record<string, unknown> | undefined;
            const issuer = str(issuerObj?.O) || str(issuerObj?.CN) || undefined;
            const subject = str(subjectObj?.CN) || undefined;

            finish({
              subject,
              issuer,
              validFrom: Number.isFinite(validFromMs) ? new Date(validFromMs).toISOString() : undefined,
              validTo: Number.isFinite(validToMs) ? new Date(validToMs).toISOString() : undefined,
              daysRemaining,
              expired: daysRemaining !== undefined ? daysRemaining < 0 : undefined,
              authorized,
              authorizationError: authorized ? undefined : authorizationError,
            });
          } catch (err) {
            finish({ error: err instanceof Error ? err.message : String(err) });
          }
        },
      );
      socket.once("error", (err) => {
        clearTimeout(timer);
        finish({ error: `TLS 连接失败：${err.message}` });
      });
    } catch (err) {
      clearTimeout(timer);
      finish({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}

/**
 * Probe an HTTP(S) site for availability, HTTP status, optional body keyword,
 * latency threshold, and (for HTTPS) TLS certificate expiry.
 * Enforces SSRF check (`assertPublicUrl`) before both HTTP and TLS checks.
 */
export async function probeSiteUptime(
  params: UptimeProbeParams,
  options: UptimeProbeOptions = {},
): Promise<UptimeProbeResult> {
  const parsed = parseUptimeUrl(params.url);
  if (!parsed) {
    throw new PluginHttpError("站点地址无效：请填写完整的 http:// 或 https:// 链接。");
  }
  const normalizedUrl = parsed.toString();

  // Strict SSRF guard before BOTH HTTP probe and TLS certificate inspection.
  if (!options.skipPublicUrlCheck) {
    await assertPublicUrl(normalizedUrl);
  }

  const expectedStatus =
    params.expectedStatus === 0 || str(params.expectedStatus) === "0"
      ? 0
      : clampInt(params.expectedStatus, 200, 100, 599);
  const expectedKeyword = str(params.expectedKeyword);
  const maxLatencyMs = clampInt(params.maxLatencyMs, DEFAULT_MAX_LATENCY_MS, 100, 60_000);
  const certWarnDays = clampInt(params.certWarnDays, DEFAULT_CERT_WARN_DAYS, 1, 90);
  const timeoutMs = clampInt(options.timeoutMs, DEFAULT_UPTIME_TIMEOUT_MS, 500, 30_000);
  const maxRetries = clampInt(options.maxRetries, 2, 0, 3);
  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleepImpl ?? defaultSleep;
  const now = options.now && Number.isFinite(options.now.getTime()) ? options.now : new Date();

  let status: number | undefined;
  let bodyText = "";
  let httpError: string | undefined;
  let latencyMs = 0;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const started = Date.now();
    try {
      const { response } = await fetchWithSafeRedirects(normalizedUrl, {
        method: "GET",
        headers: {
          "user-agent": `${USER_AGENT} uptime-monitor`,
          accept: "text/html,application/json,text/plain;q=0.9,*/*;q=0.8",
        },
        timeoutMs,
        maxRedirects: expectedStatus >= 300 && expectedStatus < 400 ? 0 : 5,
        providerLabel: "站点监控",
        fetchImpl: doFetch,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      });
      latencyMs = Math.max(0, Date.now() - started);
      status = response.status;

      if ((status === 502 || status === 503 || status === 504) && attempt < maxRetries) {
        await response.body?.cancel?.().catch(() => undefined);
        await sleep(300 * 2 ** attempt);
        continue;
      }
      if (status === 429 && attempt < maxRetries) {
        const retryAfter = clampInt(response.headers.get("retry-after"), 1, 1, 5);
        await response.body?.cancel?.().catch(() => undefined);
        await sleep(retryAfter * 1000);
        continue;
      }

      if (expectedKeyword) {
        bodyText = (await readBoundedResponseText(response, 200_000).then((r) => r.text).catch(() => ""));
      } else {
        await response.body?.cancel?.().catch(() => undefined);
      }
      httpError = undefined;
      break;
    } catch (error) {
      if (error instanceof SafeFetchError) {
        throw error;
      }
      latencyMs = Math.max(0, Date.now() - started);
      httpError = error instanceof Error ? error.message : String(error);
      status = undefined;
      if (attempt < maxRetries) {
        await sleep(300 * 2 ** attempt);
        continue;
      }
    }
  }

  const nonCertIssues: string[] = [];
  const certIssues: string[] = [];
  let keywordMatched: boolean | undefined;

  if (httpError) {
    nonCertIssues.push(`站点不可达：${httpError}`);
  } else if (status !== undefined) {
    const statusOk = expectedStatus === 0 ? status >= 200 && status < 300 : status === expectedStatus;
    if (!statusOk) {
      const expText = expectedStatus === 0 ? "2xx" : String(expectedStatus);
      nonCertIssues.push(`HTTP 状态码异常：期望 ${expText}，实际 ${status}`);
    }
    if (expectedKeyword) {
      keywordMatched = bodyText.includes(expectedKeyword);
      if (!keywordMatched) {
        nonCertIssues.push(`响应内容缺少预期关键词「${expectedKeyword}」`);
      }
    }
    if (latencyMs > maxLatencyMs) {
      nonCertIssues.push(`响应延迟过高：${latencyMs}ms（阈值 ${maxLatencyMs}ms）`);
    }
  }

  let certDaysRemaining: number | undefined;
  let certIssuer: string | undefined;
  let certValidTo: string | undefined;
  let certError: string | undefined;

  if (parsed.protocol === "https:") {
    const certInfo = options.checkTlsCertImpl
      ? await options.checkTlsCertImpl(parsed, timeoutMs)
      : await checkTlsCertificate(parsed, {
          timeoutMs,
          now,
          skipPublicUrlCheck: options.skipPublicUrlCheck,
        });
    certDaysRemaining = certInfo.daysRemaining;
    certIssuer = certInfo.issuer;
    certValidTo = certInfo.validTo;
    certError = certInfo.error;

    if (certInfo.error) {
      certIssues.push(`TLS 证书检查异常：${certInfo.error}`);
    } else {
      const isExpired = Boolean(certInfo.expired || (certInfo.daysRemaining !== undefined && certInfo.daysRemaining < 0));
      if (isExpired) {
        certIssues.push(`TLS 证书已过期（到期日 ${certInfo.validTo?.slice(0, 10) ?? "未知"}）`);
      } else if (certInfo.daysRemaining !== undefined && certInfo.daysRemaining <= certWarnDays) {
        certIssues.push(
          `TLS 证书即将过期：剩余 ${certInfo.daysRemaining} 天（预警阈值 ${certWarnDays} 天，到期日 ${certInfo.validTo?.slice(0, 10) ?? "未知"}）`,
        );
      }
      if (certInfo.authorized === false && !isExpired) {
        certIssues.push(
          `TLS 证书校验未通过（可能为自签名、域名不匹配或不受信任 CA）：${certInfo.authorizationError || "untrusted certificate"}`,
        );
      }
    }
  }

  const issues = [...nonCertIssues, ...certIssues];
  return {
    url: normalizedUrl,
    ok: issues.length === 0,
    status,
    latencyMs,
    keywordMatched,
    certDaysRemaining,
    certIssuer,
    certValidTo,
    certError,
    error: httpError,
    issues,
    certOnlyIssue: nonCertIssues.length === 0 && certIssues.length > 0,
    checkedAt: now.toISOString(),
  };
}

export async function fetchUptimeSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<UptimeProbeOptions, "timeoutMs"> = {},
): Promise<SourceItem[]> {
  const parsed = parseUptimeUrl(source.config.url);
  if (!parsed) {
    throw new PluginHttpError("站点巡检来源缺少有效的 http(s):// 站点链接。");
  }

  const defaultTimeoutMs = clampInt(pluginConfig.defaultTimeoutMs, DEFAULT_UPTIME_TIMEOUT_MS, 1_000, 30_000);
  const defaultCertWarnDays = clampInt(pluginConfig.defaultCertWarnDays, DEFAULT_CERT_WARN_DAYS, 1, 90);
  const expectedStatus =
    source.config.expectedStatus === 0 ? 0 : clampInt(source.config.expectedStatus, 200, 100, 599);
  const expectedKeyword = str(source.config.expectedKeyword) || undefined;
  const maxLatencyMs = clampInt(source.config.maxLatencyMs, DEFAULT_MAX_LATENCY_MS, 100, 60_000);
  const certWarnDays = clampInt(source.config.certWarnDays, defaultCertWarnDays, 1, 90);
  const alertOnly = source.config.alertOnly === undefined ? true : Boolean(source.config.alertOnly);

  const result = await probeSiteUptime(
    {
      url: parsed.toString(),
      expectedStatus,
      expectedKeyword,
      maxLatencyMs,
      certWarnDays,
    },
    {
      ...options,
      timeoutMs: defaultTimeoutMs,
    },
  );

  const now = options.now ?? new Date();
  const day = localDayString(now);
  const urlHash = createHash("sha256").update(result.url).digest("hex").slice(0, 10);
  const certSummary =
    result.certDaysRemaining !== undefined
      ? `TLS 证书剩余 ${result.certDaysRemaining} 天${result.certIssuer ? `（签发方: ${result.certIssuer}）` : ""}`
      : result.certError
        ? `TLS 证书: ${result.certError}`
        : "";

  if (result.ok) {
    if (alertOnly) return [];
    const meta = [
      `目标: ${result.url}`,
      `HTTP 状态: ${result.status ?? "-"}`,
      `响应耗时: ${result.latencyMs}ms`,
      certSummary,
    ]
      .filter(Boolean)
      .join(" · ");
    return [
      {
        externalId: `uptime:${urlHash}:${day}:ok`,
        title: `[巡检正常] ${parsed.host} (HTTP ${result.status ?? "-"}, ${result.latencyMs}ms)`.slice(0, 200),
        url: result.url,
        abstract: meta,
        publishedAt: result.checkedAt,
      },
    ];
  }

  const issueHash = createHash("sha256").update(result.issues.join("|")).digest("hex").slice(0, 8);
  const tag = result.certOnlyIssue ? "[证书临期]" : "[站点异常]";
  const meta = [
    `目标: ${result.url}`,
    result.status !== undefined ? `HTTP 状态: ${result.status}` : "HTTP 请求失败",
    `响应耗时: ${result.latencyMs}ms`,
    certSummary,
  ]
    .filter(Boolean)
    .join(" · ");

  return [
    {
      externalId: `uptime:${urlHash}:${day}:${issueHash}`,
      title: `${tag} ${parsed.host}: ${result.issues[0]}`.slice(0, 200),
      url: result.url,
      abstract: [meta, "发现异常:\n" + result.issues.map((i) => `- ${i}`).join("\n")].join("\n\n").slice(0, 3_500),
      publishedAt: result.checkedAt,
    },
  ];
}

export async function testUptimeConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<UptimeProbeOptions, "timeoutMs"> = {},
): Promise<PluginTestResult> {
  const firstSource = context.store.listSources().find((s) => s.type === "uptime" && parseUptimeUrl(s.config.url));
  if (!firstSource) {
    return {
      ok: true,
      message: "站点可用性与证书巡检已就绪：请先添加一个站点巡检来源（或直接在对话中调用 uptime_check 工具）。",
    };
  }

  const timeoutMs = clampInt(context.config.defaultTimeoutMs, DEFAULT_UPTIME_TIMEOUT_MS, 1_000, 30_000);
  const defaultCertWarnDays = clampInt(context.config.defaultCertWarnDays, DEFAULT_CERT_WARN_DAYS, 1, 90);
  try {
    const result = await probeSiteUptime(
      {
        url: str(firstSource.config.url),
        expectedStatus: firstSource.config.expectedStatus === 0 ? 0 : clampInt(firstSource.config.expectedStatus, 200, 100, 599),
        expectedKeyword: str(firstSource.config.expectedKeyword) || undefined,
        maxLatencyMs: clampInt(firstSource.config.maxLatencyMs, DEFAULT_MAX_LATENCY_MS, 100, 60_000),
        certWarnDays: clampInt(firstSource.config.certWarnDays, defaultCertWarnDays, 1, 90),
      },
      { ...options, timeoutMs },
    );
    if (result.ok) {
      const certNote = result.certDaysRemaining !== undefined ? `，证书剩余 ${result.certDaysRemaining} 天` : "";
      return {
        ok: true,
        message: `站点 ${result.url} 巡检正常（HTTP ${result.status}，耗时 ${result.latencyMs}ms${certNote}）`,
        detail: { url: result.url, status: result.status, latencyMs: result.latencyMs, certDaysRemaining: result.certDaysRemaining },
      };
    }
    return {
      ok: false,
      message: `站点 ${result.url} 巡检异常：${result.issues.join("；")}`,
      detail: { url: result.url, status: result.status, latencyMs: result.latencyMs, issues: result.issues },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

export const uptimePlugin: PluginManifest = {
  id: "uptime",
  name: "站点可用性与证书巡检",
  description: "定时巡检网站与接口的 HTTP 可用性、响应延迟、页面关键词及 HTTPS TLS 证书到期天数，异常时即时告警。",
  icon: "🩺",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "7×24 小时守望你的核心站点与接口，在服务宕机、响应变慢或 SSL 证书即将过期前主动提醒。",
  setupHint: "免配置开箱即用；在来源中添加需要监控的公网 https:// 地址即可（自动拦截内网地址以防 SSRF）。",
  fields: [
    {
      key: "defaultTimeoutMs",
      label: "默认超时时间（毫秒）",
      type: "number",
      default: DEFAULT_UPTIME_TIMEOUT_MS,
      min: 1000,
      max: 30000,
      hint: "单次 HTTP 探测与 TLS 握手的超时上限（1000-30000ms）。",
    },
    {
      key: "defaultCertWarnDays",
      label: "默认证书临期预警天数",
      type: "number",
      default: DEFAULT_CERT_WARN_DAYS,
      min: 1,
      max: 90,
      hint: "HTTPS 证书剩余天数小于等于该阈值时触发预警。",
    },
  ],
  source: {
    types: ["uptime"],
    label: "站点可用性巡检",
    description: "按目标 URL 轮询 HTTP 状态、耗时、关键词与 TLS 证书有效期。",
    observe: "poll",
    sourceFields: [
      {
        key: "url",
        label: "目标站点 URL",
        type: "url",
        required: true,
        placeholder: "https://example.com/health",
        hint: "仅允许公网 http:// 或 https:// 地址。",
      },
      {
        key: "expectedStatus",
        label: "期望 HTTP 状态码",
        type: "number",
        default: 200,
        min: 100,
        max: 599,
        hint: "默认 200；工具调用传 0 可匹配任意 2xx 状态码。",
      },
      {
        key: "expectedKeyword",
        label: "页面/接口预期关键词（可选）",
        type: "text",
        placeholder: "例如 ok 或 healthy",
      },
      {
        key: "maxLatencyMs",
        label: "最大允许延迟（毫秒）",
        type: "number",
        default: DEFAULT_MAX_LATENCY_MS,
        min: 100,
        max: 60000,
      },
      {
        key: "certWarnDays",
        label: "TLS 证书预警天数",
        type: "number",
        default: DEFAULT_CERT_WARN_DAYS,
        min: 1,
        max: 90,
      },
      {
        key: "alertOnly",
        label: "仅异常时告警（健康时保持静默）",
        type: "boolean",
        default: true,
      },
    ],
    fetch: ({ source, config }) => fetchUptimeSourceItems(source, config),
  },
  tools: [
    {
      name: "uptime_check",
      keywords: "可用性 站点 巡检 证书 响应时间 时延 耗时 状态码 http状态 http状态码 延迟 期望200 uptime latency tls",
      label: "即时巡检站点与证书",
      description: "Probe public HTTP(S) status, latency, keyword and TLS expiry. Pass only the URL unless the user specifies overrides. Omitted options inherit a unique matching site's policy, then plugin defaults.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "Public http:// or https:// URL to probe" },
          expectedStatus: { type: "number", description: "Override expected status code, 0 for any 2xx" },
          expectedKeyword: { type: "string", description: "Optional substring expected in response body" },
          maxLatencyMs: { type: "number", description: "Override latency threshold in ms (100-60000)" },
          certWarnDays: { type: "number", description: "Override certificate warning days (1-90). Omit to retain site policy." },
        },
        required: ["url"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const timeoutMs = clampInt(context.config.defaultTimeoutMs, DEFAULT_UPTIME_TIMEOUT_MS, 1_000, 30_000);
        const defaultCertWarnDays = clampInt(context.config.defaultCertWarnDays, DEFAULT_CERT_WARN_DAYS, 1, 90);
        try {
          const sources=context.store.listSources();
          const params = immediateProbe(args,sources,defaultCertWarnDays);
          const configured=immediateProbe({url:params.url},sources,defaultCertWarnDays);
          const result = await probeSiteUptime(params, { timeoutMs });
          if(result.status!==undefined&&Number.isFinite(result.latencyMs))context.onObservation?.({kind:"status",scope:result.url,
            items:[{key:"HTTP",value:result.status},{key:"ms",value:result.latencyMs}]});
          const lines = [
            `巡检结果: ${result.ok ? "✅ 正常" : "❌ 异常"}`,
            `目标地址: ${result.url}`,
            `本次判定标准：HTTP ${params.expectedStatus || "2xx"}，延迟上限 ${params.maxLatencyMs}ms，HTTPS 证书预警阈值 ${params.certWarnDays} 天`,
            `未覆盖时的配置：HTTP ${configured.expectedStatus || "2xx"}，延迟上限 ${configured.maxLatencyMs}ms，证书预警 ${configured.certWarnDays} 天。关键词校验${params.expectedKeyword ? (args.expectedKeyword!=null?"由本次调用指定":"已从站点配置继承"):"未启用"}。`,
            result.status !== undefined ? `HTTP 状态: ${result.status}` : "HTTP 状态: 请求失败",
            `响应耗时: ${result.latencyMs}ms`,
            result.keywordMatched !== undefined ? `关键词校验: ${result.keywordMatched ? "通过" : "未命中"}` : "",
            result.certDaysRemaining !== undefined
              ? `TLS 证书: 剩余 ${result.certDaysRemaining} 天（到期 ${result.certValidTo?.slice(0, 10) ?? "未知"}${result.certIssuer ? `，签发方 ${result.certIssuer}` : ""}）`
              : result.certError
                ? `TLS 证书异常: ${result.certError}`
                : "",
            result.issues.length ? `异常项:\n${result.issues.map((i) => `- ${i}`).join("\n")}` : "",
          ].filter(Boolean);
          return toolOk(lines.join("\n"));
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【站点可用性与证书巡检插件】\n" +
    "- 汇报异常时清晰列出目标 URL、HTTP 状态码/错误原因、响应延迟、TLS 证书剩余天数与到期日期，便于快速排障。\n" +
    "- 如需复测站点当前状态，可调用 uptime_check；禁止编造未实测的耗时或证书到期日。",
  chatHint: "可即时探测公网站点可用性、延迟、关键词及 HTTPS TLS 证书剩余有效期。",
  test: (context) => testUptimeConnection(context),
};
