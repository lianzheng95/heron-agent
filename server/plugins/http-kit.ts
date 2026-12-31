import fs from "node:fs";
import path from "node:path";
import { SafeFetchError, assertPublicUrl } from "../net.js";
import type { ToolExecutionResult } from "./types.js";
import { USER_AGENT } from "../version.js";

export const DEFAULT_PLUGIN_TIMEOUT_MS = 15_000;
export const DEFAULT_PLUGIN_MAX_RETRIES = 2;
export const DEFAULT_PLUGIN_MAX_BYTES = 4 * 1024 * 1024;
export const DEFAULT_PLUGIN_MAX_REDIRECTS = 5;

const SENSITIVE_REDIRECT_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "x-api-key",
  "x-api-token",
  "x-auth-token",
  "x-token",
  "x-subscription-token",
  "private-token",
  "x-cg-demo-api-key",
  "x-acs-dingtalk-access-token",
]);

export interface PluginHttpOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxRetries?: number;
  maxBytes?: number;
  maxRedirects?: number;
  providerLabel: string;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export class PluginHttpError extends Error {
  readonly status?: number;
  readonly bodySnippet?: string;
  constructor(message: string, status?: number, bodySnippet?: string) {
    super(message);
    this.name = "PluginHttpError";
    this.status = status;
    this.bodySnippet = bodySnippet;
  }
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function finiteNum(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "" || typeof value === "boolean") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = finiteNum(value);
  if (parsed === undefined) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

export function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function normalizeBaseUrl(raw: unknown, fallback: string): string {
  return (str(raw) || fallback).replace(/\/+$/, "");
}

/** Strict YYYY-MM-DD validation (rejects calendar rollover like 2026-02-31). */
export function isValidIsoDate(raw: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

const MAX_JS_DATE_MS = 8.64e15;

/** Safely convert a millisecond epoch value to ISO-8601 without throwing RangeError on out-of-range values. */
export function safeIsoFromMs(ms: number | undefined): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0 || Math.abs(ms) > MAX_JS_DATE_MS) {
    return undefined;
  }
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

/** Safely convert a Unix seconds epoch value to ISO-8601 without throwing RangeError. */
export function safeIsoFromSec(sec: number | undefined): string | undefined {
  if (sec === undefined || !Number.isFinite(sec) || sec <= 0) return undefined;
  return safeIsoFromMs(sec * 1000);
}

export function localDayString(date: Date): string {
  const safe = Number.isFinite(date.getTime()) ? date : new Date();
  const y = safe.getFullYear();
  const m = String(safe.getMonth() + 1).padStart(2, "0");
  const d = String(safe.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function toolOk(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: false };
}

export function toolFail(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: true };
}

export function safeHttpUrl(raw: unknown, fallback: string): string {
  const text = str(raw);
  return /^https?:\/\//i.test(text) ? text : fallback;
}

/**
 * Check whether `realTarget` stays strictly inside `realRoot`.
 * Both paths should already be resolved via `realpath` / `realpathSync`.
 * Uses exact path-segment checks so legitimate filenames starting with `..`
 * (e.g. `..inbox.md`, `...notes.md`) are NOT falsely rejected as `..` traversal,
 * while true parent escapes (`..`, `../escape`), sibling prefixes (`root-evil`),
 * and cross-drive paths on Windows are strictly rejected.
 */
export function isRealPathContained(realRoot: string, realTarget: string): boolean {
  const normRoot = process.platform === "win32" ? realRoot.toLowerCase() : realRoot;
  const normTarget = process.platform === "win32" ? realTarget.toLowerCase() : realTarget;
  const rel = path.relative(normRoot, normTarget);
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || rel.startsWith("../")) return false;
  return !path.isAbsolute(rel);
}

/**
 * Verify a candidate file/directory resolves strictly inside `rootDir` via `realpathSync`,
 * preventing `..` traversal and escaping symlinks.
 */
export function resolveContainedPath(rootDir: string, candidatePath: string): string | undefined {
  try {
    const realRoot = fs.realpathSync(rootDir);
    const realTarget = fs.realpathSync(candidatePath);
    return isRealPathContained(realRoot, realTarget) ? realTarget : undefined;
  } catch {
    return undefined;
  }
}

function decodeUtf8SafeTruncated(buf: Buffer, truncated: boolean): string {
  if (!truncated || buf.length === 0) return buf.toString("utf8");
  // Drop up to 3 trailing bytes of a split multi-byte UTF-8 codepoint so CJK text never ends with U+FFFD.
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let trim = 0; trim <= 3 && buf.length > trim; trim += 1) {
    try {
      return decoder.decode(buf.subarray(0, buf.length - trim));
    } catch {
      continue;
    }
  }
  return buf.toString("utf8");
}

/** Read a Response body up to `maxBytes` UTF-8 bytes so huge payloads cannot OOM the process. */
export async function readBoundedResponseText(
  response: Response,
  maxBytes = DEFAULT_PLUGIN_MAX_BYTES,
): Promise<{ text: string; truncated: boolean }> {
  if (!response.body || typeof response.body.getReader !== "function") {
    const raw = await response.text();
    const buf = Buffer.from(raw, "utf8");
    if (buf.length <= maxBytes) return { text: raw, truncated: false };
    return { text: decodeUtf8SafeTruncated(buf.subarray(0, maxBytes), true), truncated: true };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) chunks.push(value.subarray(0, remaining));
        truncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const merged = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
  return { text: decodeUtf8SafeTruncated(merged, truncated), truncated };
}

function stripCrossOriginHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!SENSITIVE_REDIRECT_HEADERS.has(key.toLowerCase())) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Perform an HTTP fetch with manual redirect handling, re-running `assertPublicUrl`
 * on every redirect hop to prevent SSRF bypasses and stripping credentials on
 * cross-origin redirects.
 */
export async function fetchWithSafeRedirects(
  initialUrl: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs: number;
    maxRedirects?: number;
    providerLabel: string;
    fetchImpl?: typeof fetch;
    skipPublicUrlCheck?: boolean;
  },
): Promise<{ response: Response; finalUrl: string }> {
  const doFetch = options.fetchImpl ?? fetch;
  const maxRedirects = clampInt(options.maxRedirects, DEFAULT_PLUGIN_MAX_REDIRECTS, 0, 10);
  let currentUrl = initialUrl;
  let currentMethod = (options.method ?? "GET").toUpperCase();
  let currentBody = options.body;
  let currentHeaders: Record<string, string> = { ...(options.headers ?? {}) };

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await doFetch(currentUrl, {
      method: currentMethod,
      headers: currentHeaders,
      body: currentMethod === "GET" || currentMethod === "HEAD" ? undefined : currentBody,
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs),
    });

    if (
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308
    ) {
      if (maxRedirects === 0) {
        return { response, finalUrl: currentUrl };
      }
      const location = response.headers.get("location");
      await response.body?.cancel?.().catch(() => undefined);
      if (!location) {
        throw new PluginHttpError(`${options.providerLabel} 重定向响应缺少 Location（HTTP ${response.status}）`, response.status);
      }
      if (hop >= maxRedirects) {
        throw new PluginHttpError(`${options.providerLabel} 重定向次数过多（>${maxRedirects} 次）`, response.status);
      }
      let resolved: URL;
      let prevOrigin = "";
      try {
        prevOrigin = new URL(currentUrl).origin;
        resolved = new URL(location, currentUrl);
      } catch {
        throw new PluginHttpError(`${options.providerLabel} 重定向地址无效：${location}`, response.status);
      }
      if (!options.skipPublicUrlCheck) {
        await assertPublicUrl(resolved.toString());
      }
      if (resolved.origin !== prevOrigin) {
        currentHeaders = stripCrossOriginHeaders(currentHeaders);
      }
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && currentMethod === "POST")
      ) {
        currentMethod = "GET";
        currentBody = undefined;
        const cleaned: Record<string, string> = {};
        for (const [k, v] of Object.entries(currentHeaders)) {
          const lower = k.toLowerCase();
          if (lower !== "content-type" && lower !== "content-length") cleaned[k] = v;
        }
        currentHeaders = cleaned;
      }
      currentUrl = resolved.toString();
      continue;
    }

    return { response, finalUrl: currentUrl };
  }

  throw new PluginHttpError(`${options.providerLabel} 重定向次数过多`);
}

/**
 * Resilient HTTP request returning raw text + headers + status.
 * Enforces SSRF check (`assertPublicUrl`) across redirects, bounded body size,
 * timeout (`AbortSignal.timeout`), bounded exponential backoff on 502/503/504/429/network errors,
 * and clear Chinese errors.
 */
export async function pluginRequestText(
  url: string,
  options: PluginHttpOptions,
): Promise<{ status: number; headers: Headers; text: string }> {
  if (!options.skipPublicUrlCheck) {
    await assertPublicUrl(url);
  }

  const sleep = options.sleepImpl ?? defaultSleep;
  const timeoutMs = clampInt(options.timeoutMs, DEFAULT_PLUGIN_TIMEOUT_MS, 500, 60_000);
  const maxRetries = clampInt(options.maxRetries, DEFAULT_PLUGIN_MAX_RETRIES, 0, 4);
  const maxBytes = clampInt(options.maxBytes, DEFAULT_PLUGIN_MAX_BYTES, 1024, 20 * 1024 * 1024);
  const headers: Record<string, string> = {
    "user-agent": `${USER_AGENT} (local personal agent)`,
    ...options.headers,
  };

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const { response } = await fetchWithSafeRedirects(url, {
        method: options.method ?? "GET",
        headers,
        body: options.body,
        timeoutMs,
        maxRedirects: options.maxRedirects,
        providerLabel: options.providerLabel,
        fetchImpl: options.fetchImpl,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      });

      if (response.ok) {
        const { text } = await readBoundedResponseText(response, maxBytes);
        return { status: response.status, headers: response.headers, text };
      }

      if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < maxRetries) {
        await response.body?.cancel?.().catch(() => undefined);
        await sleep(300 * 2 ** attempt);
        continue;
      }

      if (response.status === 429) {
        const retryAfter = clampInt(response.headers.get("retry-after"), 1, 1, 5);
        await response.body?.cancel?.().catch(() => undefined);
        if (attempt < maxRetries) {
          await sleep(retryAfter * 1000);
          continue;
        }
        throw new PluginHttpError(`${options.providerLabel} 触发限流（HTTP 429），请稍后重试。`, 429);
      }

      const snippet = (await readBoundedResponseText(response, 4096).then((r) => r.text).catch(() => ""))
        .trim()
        .slice(0, 200);
      if (response.status === 401) {
        throw new PluginHttpError(
          `${options.providerLabel} 凭据无效或已过期（HTTP 401），请在插件设置中检查配置。`,
          401,
          snippet,
        );
      }
      if (response.status === 403) {
        throw new PluginHttpError(
          `${options.providerLabel} 拒绝访问（HTTP 403）：请检查权限范围或凭据状态。`,
          403,
          snippet,
        );
      }
      if (response.status === 404) {
        throw new PluginHttpError(
          `${options.providerLabel} 找不到目标资源（HTTP 404），请检查 ID 或地址。`,
          404,
          snippet,
        );
      }
      if (response.status === 400) {
        throw new PluginHttpError(
          `${options.providerLabel} 请求参数无效（HTTP 400）${snippet ? `：${snippet}` : ""}`,
          400,
          snippet,
        );
      }

      throw new PluginHttpError(
        `${options.providerLabel} 请求失败（HTTP ${response.status}）${snippet ? `：${snippet}` : ""}`,
        response.status,
        snippet,
      );
    } catch (error) {
      if (error instanceof PluginHttpError || error instanceof SafeFetchError) {
        throw error;
      }
      lastError = error;
      if (attempt < maxRetries) {
        await sleep(300 * 2 ** attempt);
        continue;
      }
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError ?? "network error");
  throw new PluginHttpError(`连接 ${options.providerLabel} 失败：${msg}`);
}

export async function pluginRequestJson<T>(url: string, options: PluginHttpOptions): Promise<T> {
  const { status, text } = await pluginRequestText(url, {
    ...options,
    headers: { accept: "application/json", ...options.headers },
  });
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new PluginHttpError(`${options.providerLabel} 返回了无法解析的 JSON（HTTP ${status}）`, status);
  }
}

export function stripHtmlTags(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    // Consume each run once. Retrying a required newline at every space
    // made pages padded to the response limit block the event loop.
    .replace(/[ \t]+(\n)?/g, (run, newline) => newline ?? (run.length===1?run:" "))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
