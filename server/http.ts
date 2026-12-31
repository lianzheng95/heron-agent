import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { log } from "./logger.js";

const LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export const JSON_LIMIT_MB = 6;

function hostnameOfHostHeader(host: string | undefined): string {
  const raw = (host ?? "").toLowerCase();
  const match = /^(\[::1\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/.exec(raw);
  if (!match || (match[2] && Number(match[2]) > 65535)) return "";
  return match[1];
}

/**
 * DNS-rebinding / tunnel guard: the control plane only answers requests whose
 * Host is loopback (plus explicit `HERON_ALLOWED_HOSTS`). A remote tunnel may
 * still deliver inbound webhooks under `/api/hooks/*`, but every other API is
 * refused so a public URL cannot expose settings, chat, or the evolution APIs.
 */
export function hostGuard(req: Request, res: Response, next: NextFunction): void {
  const hostname = hostnameOfHostHeader(req.get("host"));
  const configured = (process.env.HERON_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (LOCAL_HOSTNAMES.has(hostname) || configured.includes(hostname)) {
    next();
    return;
  }
  if (req.path.startsWith("/api/hooks/")) {
    next();
    return;
  }
  log.warn("host_rejected", { id: res.locals.requestId });
  res.status(403).json({ ok: false, code: "bad_host", error: "只接受本机访问" });
}

/** Attach a request id, baseline security headers, and emit one structured access log line per request. */
export function requestContext(req: Request, res: Response, next: NextFunction): void {
  const id = randomUUID().slice(0, 12);
  res.locals.requestId = id;
  res.setHeader("x-request-id", id);
  if (/^\/api(?:\/|$)/i.test(req.path)) {
    res.setHeader("cache-control", "no-store");
    res.setHeader("cross-origin-resource-policy", "same-origin");
  }
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("referrer-policy", "no-referrer");
  const started = Date.now();
  res.on("finish", () => {
    log.info("http", {
      id,
      method: req.method,
      route: typeof req.route?.path === "string" ? req.route.path : "(unmatched)",
      status: res.statusCode,
      ms: Date.now() - started,
    });
  });
  next();
}

/** The built-in UI and the Vite proxy are same-origin. CLI clients and
 * signed webhook deliveries normally send neither Origin nor Fetch Metadata. */
export function originGuard(req: Request, res: Response, next: NextFunction): void {
  const origin = req.get("origin");
  const site = req.get("sec-fetch-site");
  const write = !["GET", "HEAD", "OPTIONS"].includes(req.method);
  const api = /^\/api(?:\/|$)/i.test(req.path);
  if (!write && !api) return next();
  if (!origin && (!site || site === "none" || site === "same-origin")) return next();
  if (origin) {
    const host = req.get("host");
    if (host && LOCAL_HOSTNAMES.has(hostnameOfHostHeader(host)) &&
        origin === req.protocol + "://" + host.toLowerCase() &&
        (!site || site === "same-origin" || site === "none")) return next();
  }
  log.warn("origin_rejected", { id: res.locals.requestId });
  res.status(403).json({ ok: false, code: "bad_origin", error: "请通过 Heron 的同源页面访问" });
}

export function notFound(req: Request, res: Response): void {
  res.status(404).json({ ok: false, code: "not_found", error: "未知接口" });
}

export function errorHandler(
  error: Error,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  log.error("unhandled", {
    id: res.locals.requestId,
    method: req.method,
    route: typeof req.route?.path === "string" ? req.route.path : "(unmatched)",
    kind: error.name,
  });
  if (res.headersSent) {
    res.end();
    return;
  }
  // body-parser tags client faults with a numeric status (400 bad JSON, 413
  // over the JSON limit, 415 unsupported charset). Reporting those as 500 made
  // a malformed webhook look like a server outage to the sender, so keep the
  // 4xx status while still hiding internals behind a stable message.
  const rawStatus = Number(
    (error as { status?: number; statusCode?: number }).status ??
      (error as { statusCode?: number }).statusCode,
  );
  const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 500 ? rawStatus : 500;
  const message =
    status === 413
      ? `请求体过大（上限 ${JSON_LIMIT_MB} MB）`
      : status === 415
        ? "不支持的请求体编码"
        : status === 400
          ? "请求体不是合法的 JSON"
          : "服务器内部错误";
  res.status(status).json({
    ok: false,
    code: status === 413 ? "payload_too_large" : status === 500 ? "internal" : "bad_request",
    error: message,
  });
}
