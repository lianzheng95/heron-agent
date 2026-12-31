const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
export type LogLevel = keyof typeof LEVELS;

function threshold(): number {
  const configured = (process.env.LOG_LEVEL ?? "info") as LogLevel;
  return LEVELS[configured] ?? LEVELS.info;
}

// Only retain operational metadata. Arbitrary error text, paths, names, chat
// identifiers and SDK output can contain private data even after key masking.
export function logMetadata(message: string, fields: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const key of ["count", "bytes", "ms", "status", "textChars", "ownerPid", "users", "failed"]) {
    const value = fields[key];
    if (typeof value === "number" && Number.isFinite(value)) safe[key] = value;
    else if (Array.isArray(value)) safe[key] = value.length;
  }
  if (message === "server_started") safe.version = fields.version;
  if (["http", "unhandled", "origin_rejected", "host_rejected"].includes(message)) {
    safe.id = fields.id;
    safe.method = fields.method;
    safe.route = fields.route;
    safe.kind = fields.kind;
  }
  if (typeof fields.error === "string") {
    const status = /\bHTTP (\d{3})\b/.exec(fields.error);
    if (status) safe.httpStatus = Number(status[1]);
  }
  return safe;
}

function emit(level: LogLevel, message: string, fields: Record<string, unknown> = {}): void {
  if (LEVELS[level] < threshold()) return;
  const line = JSON.stringify({ ts: new Date().toISOString(), level, message, ...logMetadata(message, fields) });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const log = {
  debug: (message: string, fields?: Record<string, unknown>) => emit("debug", message, fields),
  info: (message: string, fields?: Record<string, unknown>) => emit("info", message, fields),
  warn: (message: string, fields?: Record<string, unknown>) => emit("warn", message, fields),
  error: (message: string, fields?: Record<string, unknown>) => emit("error", message, fields),
};
