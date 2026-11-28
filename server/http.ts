import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { log } from "./logger.js";

const LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** Attach a request id and emit one structured access log line per request. */
export function requestContext(req: Request, res: Response, next: NextFunction): void {
  const id = randomUUID().slice(0, 12);
  res.locals.requestId = id;
  res.setHeader("x-request-id", id);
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
  let hostname = "";
  try {
    hostname = new URL(origin).hostname;
  } catch {
    res.status(403).json({ ok: false, code: "bad_origin", error: "Origin 无法解析" });
    return;
  }
  if (LOCAL_HOSTNAMES.has(hostname)) {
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
  res.status(500).json({ ok: false, code: "internal", error: "服务器内部错误" });
}
