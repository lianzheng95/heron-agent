import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { log } from "./logger.js";

const LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function hostnameOfHostHeader(host: string | undefined): string {
  const raw = (host ?? "").trim().toLowerCase();
  if (!raw) return "";
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    return end >= 0 ? raw.slice(0, end + 1) : raw;
  }
  return raw.split(":")[0] ?? "";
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
  log.warn("host_rejected", { host: req.get("host"), path: req.path });
  res.status(403).json({ ok: false, code: "bad_host", error: "只接受本机访问" });
}

/** Attach a request id, baseline security headers, and emit one structured access log line per request. */
export function requestContext(req: Request, res: Response, next: NextFunction): void {
  const id = randomUUID().slice(0, 12);
  res.locals.requestId = id;
  res.setHeader("x-request-id", id);
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("referrer-policy", "no-referrer");
  const started = Date.now();
  res.on("finish", () => {
    log.info("http", {
      id,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      ms: Date.now() - started,
    });
  });
  next();
}

/**
 * CSRF guard for a local-only server: a browser sends Origin on every
 * non-GET request, so rejecting foreign origins stops a random website from
 * driving the API through the user's browser. Non-browser clients (curl,
 * scripts) send no Origin and are unaffected.
 */
export function originGuard(req: Request, res: Response, next: NextFunction): void {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
    next();
    return;
  }
  const origin = req.get("origin");
  if (!origin) {
    next();
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    res.status(403).json({ ok: false, code: "bad_origin", error: "Origin 无法解析" });
    return;
  }
  if ((parsed.protocol === "http:" || parsed.protocol === "https:") && LOCAL_HOSTNAMES.has(parsed.hostname)) {
    next();
    return;
  }
  log.warn("origin_rejected", { origin, path: req.path });
  res.status(403).json({ ok: false, code: "bad_origin", error: "只接受本机来源的写请求" });
}

export function notFound(req: Request, res: Response): void {
  res.status(404).json({ ok: false, code: "not_found", error: `未知接口：${req.method} ${req.path}` });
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
    path: req.path,
    error: error.message,
    stack: error.stack?.split("\n").slice(0, 4).join(" | "),
  });
  if (res.headersSent) {
    res.end();
    return;
  }
  // body-parser tags client faults with a numeric status (400 bad JSON, 413
  // over the 1 MB limit, 415 unsupported charset). Reporting those as 500 made
  // a malformed webhook look like a server outage to the sender, so keep the
  // 4xx status while still hiding internals behind a stable message.
  const rawStatus = Number(
    (error as { status?: number; statusCode?: number }).status ??
      (error as { statusCode?: number }).statusCode,
  );
  const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 500 ? rawStatus : 500;
  const message =
    status === 413
      ? "请求体过大（上限 1 MB）"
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
