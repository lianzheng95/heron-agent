import fs from "node:fs";
import path from "node:path";

/**
 * Task progress checkpoints (resume-after-disconnect).
 *
 * A background task streams its agent transcript to the control plane after
 * every completed turn. The snapshot lives next to traces as
 * `<dataDir>/checkpoints/<taskId>.json`, so a task interrupted by a crash, a
 * restart or an expired lease can be re-run from where it stopped instead of
 * repeating every tool call. Checkpoints are files on purpose: they are
 * advisory, high-churn and must not require a schema migration.
 */

export type CheckpointStatus = "running" | "interrupted" | "done" | "failed" | "cancelled";

export interface TaskCheckpoint {
  taskId: string;
  runId?: string;
  /** Queue attempt (tasks.attempts) that wrote this checkpoint. */
  attempt: number;
  status: CheckpointStatus;
  /** Cumulative agent steps across resumed attempts. */
  steps: number;
  lastTool?: string;
  lastToolAt?: string;
  startedAt: string;
  updatedAt: string;
  /** Agent message transcript so far (trimmed), used to seed a resumed run. */
  messages: unknown[];
  partialText?: string;
  /** Set when this attempt resumed an interrupted run. */
  resumedFrom?: { runId?: string; attempt: number; steps: number; at: string };
  error?: string;
}

/** What the API exposes: never the transcript. */
export type CheckpointView = Omit<TaskCheckpoint, "messages" | "partialText">;

export const CHECKPOINT_MAX_MESSAGES = 60;
export const CHECKPOINT_MAX_BYTES = 200_000;
const MAX_BLOCK_TEXT = 8_000;
const MAX_PARTIAL_TEXT = 4_000;
export const CHECKPOINT_KEEP_MS = 7 * 86_400_000;

const SAFE_ID = /^[A-Za-z0-9_.-]{1,160}$/;

export function checkpointDir(dataDir: string): string {
  return path.join(dataDir, "checkpoints");
}

export function checkpointPath(dataDir: string, taskId: string): string | undefined {
  if (!SAFE_ID.test(taskId) || taskId.includes("..")) return undefined;
  return path.join(checkpointDir(dataDir), `${taskId}.json`);
}

function truncateText(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…[truncated ${value.length - max} chars]` : value;
}

/** Shrink oversized text blocks inside one agent message without changing its shape. */
function shrinkMessage(message: unknown, maxText: number): unknown {
  if (!message || typeof message !== "object") return message;
  const record = message as Record<string, unknown>;
  const content = record.content;
  if (typeof content === "string") return { ...record, content: truncateText(content, maxText) };
  if (!Array.isArray(content)) return record;
  return {
    ...record,
    content: content
      .filter((block) => !(block && typeof block === "object" && (block as { type?: unknown }).type === "image"))
      .map((block) => {
        if (!block || typeof block !== "object") return block;
        const typed = block as Record<string, unknown>;
        if (typeof typed.text === "string") return { ...typed, text: truncateText(typed.text, maxText) };
        if (typeof typed.thinking === "string") return { ...typed, thinking: truncateText(typed.thinking, maxText) };
        return typed;
      }),
  };
}

function roleOf(message: unknown): string {
  return message && typeof message === "object" ? String((message as { role?: unknown }).role ?? "") : "";
}

function byteSize(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * Trim a transcript to a resumable size: keep the first message (the original
 * task) plus the newest tail, never starting the tail on an orphaned tool
 * result (providers reject a tool result without its tool call).
 */
export function trimMessages(
  messages: unknown[],
  maxMessages = CHECKPOINT_MAX_MESSAGES,
  maxBytes = CHECKPOINT_MAX_BYTES,
): unknown[] {
  if (!Array.isArray(messages) || !messages.length) return [];
  const shrunk = messages.map((message) => shrinkMessage(message, MAX_BLOCK_TEXT));
  const head = shrunk[0];
  let tail = shrunk.slice(1);
  if (tail.length > maxMessages - 1) tail = tail.slice(tail.length - (maxMessages - 1));
  const fix = () => {
    while (tail.length && roleOf(tail[0]) === "toolResult") tail = tail.slice(1);
  };
  fix();
  while (tail.length && byteSize([head, ...tail]) > maxBytes) {
    tail = tail.slice(1);
    fix();
  }
  const result = [head, ...tail];
  if (byteSize(result) > maxBytes) {
    // Even the head alone is too large: shrink harder rather than drop the task.
    return result.map((message) => shrinkMessage(message, 1_000));
  }
  return result;
}

function atomicWrite(file: string, data: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, data, "utf8");
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    // Windows may refuse to replace a file that another reader holds open; retry once by unlinking.
    try {
      fs.rmSync(file, { force: true });
      fs.renameSync(tmp, file);
    } catch {
      fs.rmSync(tmp, { force: true });
      throw error;
    }
  }
}

export function readCheckpoint(dataDir: string, taskId: string): TaskCheckpoint | undefined {
  const file = checkpointPath(dataDir, taskId);
  if (!file || !fs.existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as TaskCheckpoint;
    if (!parsed || parsed.taskId !== taskId) return undefined;
    if (!Array.isArray(parsed.messages)) parsed.messages = [];
    return parsed;
  } catch {
    return undefined;
  }
}

export function writeCheckpoint(
  dataDir: string,
  input: Omit<TaskCheckpoint, "updatedAt" | "startedAt" | "messages"> & {
    startedAt?: string;
    updatedAt?: string;
    messages?: unknown[];
  },
): TaskCheckpoint | undefined {
  const file = checkpointPath(dataDir, input.taskId);
  if (!file) return undefined;
  const now = input.updatedAt ?? new Date().toISOString();
  const checkpoint: TaskCheckpoint = {
    ...input,
    startedAt: input.startedAt ?? now,
    updatedAt: now,
    messages: trimMessages(input.messages ?? []),
    partialText: input.partialText ? truncateText(input.partialText, MAX_PARTIAL_TEXT) : undefined,
  };
  atomicWrite(file, `${JSON.stringify(checkpoint)}\n`);
  return checkpoint;
}

/** Merge a partial update into the existing checkpoint (no-op when none exists). */
export function updateCheckpoint(
  dataDir: string,
  taskId: string,
  patch: Partial<Omit<TaskCheckpoint, "taskId">>,
): TaskCheckpoint | undefined {
  const existing = readCheckpoint(dataDir, taskId);
  if (!existing) return undefined;
  const { updatedAt: _ignored, ...rest } = existing;
  return writeCheckpoint(dataDir, { ...rest, ...patch, taskId });
}

export function markCheckpoint(
  dataDir: string,
  taskId: string,
  status: CheckpointStatus,
  extra: { error?: string; steps?: number } = {},
): TaskCheckpoint | undefined {
  const patch: Partial<TaskCheckpoint> = { status };
  if (extra.error !== undefined) patch.error = extra.error;
  if (typeof extra.steps === "number" && Number.isFinite(extra.steps)) patch.steps = extra.steps;
  // Terminal checkpoints no longer need the transcript; keep the files small.
  if (status === "done" || status === "cancelled") patch.messages = [];
  return updateCheckpoint(dataDir, taskId, patch);
}

export function toCheckpointView(checkpoint: TaskCheckpoint): CheckpointView {
  const { messages: _messages, partialText: _partial, ...view } = checkpoint;
  return view;
}

function readAll(dataDir: string): TaskCheckpoint[] {
  const dir = checkpointDir(dataDir);
  if (!fs.existsSync(dir)) return [];
  const result: TaskCheckpoint[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const checkpoint = readCheckpoint(dataDir, name.slice(0, -".json".length));
    if (checkpoint) result.push(checkpoint);
  }
  return result;
}

export function listActiveCheckpoints(dataDir: string): TaskCheckpoint[] {
  return readAll(dataDir)
    .filter((item) => item.status === "running" || item.status === "interrupted")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Boot recovery: no worker survives a restart, so every `running` checkpoint is interrupted. */
export function markRunningInterrupted(dataDir: string): number {
  let count = 0;
  for (const item of readAll(dataDir)) {
    if (item.status !== "running") continue;
    if (markCheckpoint(dataDir, item.taskId, "interrupted")) count += 1;
  }
  return count;
}

/** Prune terminal checkpoints older than `keepMs` and leftover tmp files. */
export function deleteOld(dataDir: string, now = new Date(), keepMs = CHECKPOINT_KEEP_MS): number {
  const dir = checkpointDir(dataDir);
  if (!fs.existsSync(dir)) return 0;
  const cutoff = now.getTime() - keepMs;
  let removed = 0;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    try {
      if (name.endsWith(".tmp")) {
        if (fs.statSync(file).mtimeMs < now.getTime() - 3_600_000) {
          fs.rmSync(file, { force: true });
          removed += 1;
        }
        continue;
      }
      if (!name.endsWith(".json")) continue;
      const checkpoint = readCheckpoint(dataDir, name.slice(0, -".json".length));
      const terminal = !checkpoint || checkpoint.status === "done" || checkpoint.status === "failed" || checkpoint.status === "cancelled";
      // Interrupted checkpoints are also pruned eventually: after the keep window
      // nothing will resume them.
      const updated = checkpoint ? Date.parse(checkpoint.updatedAt) : fs.statSync(file).mtimeMs;
      const stale = !Number.isFinite(updated) || updated < cutoff;
      if (stale && (terminal || checkpoint?.status === "interrupted")) {
        fs.rmSync(file, { force: true });
        removed += 1;
      }
    } catch {
      // A locked file is not worth failing maintenance over.
    }
  }
  return removed;
}
