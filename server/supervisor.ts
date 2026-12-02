export interface ExitInfo {
  code: number | null;
  signal: string | null;
  stopping: boolean;
  /** Consecutive automatic restarts so far. */
  attempt: number;
  ranMs: number;
}

export interface RestartDecision {
  restart: boolean;
  delayMs: number;
  /** Next attempt counter to carry forward. */
  nextAttempt: number;
  reason: string;
}

const CRASH_LOOP_MS = 5_000;
const HEALTHY_RUN_MS = 60_000;
const MAX_BACKOFF_MS = 30_000;

/**
 * Decide whether the daemon should start the server again. A clean exit or a
 * requested stop always wins; repeated fast crashes back off instead of
 * spinning the machine; a long healthy run resets the attempt counter.
 */
export function decideRestart(info: ExitInfo): RestartDecision {
  if (info.stopping) {
    return { restart: false, delayMs: 0, nextAttempt: 0, reason: "stop_requested" };
  }
  if (info.code === 0) {
    return { restart: false, delayMs: 0, nextAttempt: 0, reason: "clean_exit" };
  }
  const attempt = Number.isFinite(info.attempt) ? Math.max(0, Math.floor(info.attempt)) : 0;
  const ranMs = Number.isFinite(info.ranMs) ? Math.max(0, info.ranMs) : 0;
  const nextAttempt = ranMs < HEALTHY_RUN_MS ? attempt + 1 : 1;
  const delayMs =
    ranMs < CRASH_LOOP_MS
      ? Math.min(MAX_BACKOFF_MS, 500 * 2 ** Math.min(attempt, 6))
      : 1_000;
  return {
    restart: true,
    delayMs,
    nextAttempt,
    reason: info.signal ? `signal_${info.signal}` : `exit_${info.code ?? "unknown"}`,
  };
}

/** A supervisor-level health check: is this URL answering? */
export async function checkHealth(url: string, timeoutMs = 2_000): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return response.ok;
  } catch {
    return false;
  }
}
