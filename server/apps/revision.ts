/**
 * Optimistic concurrency for the office suite (Phase 1 of COLLABORATION.md).
 *
 * Three apps write the same JSON document rows from multiple clients (several
 * browser windows of one local user, the desktop shell, and the Agent's tools).
 * Historically the last writer silently won. Every document/sheet/deck now owns
 * a monotonically increasing `revision`:
 *
 *   - every mutation bumps `revision` (inside the same SQLite transaction as the
 *     content write);
 *   - a writer may pass `expectedRevision` (JSON body field or `if-match` header);
 *     if the stored revision differs the write is rejected with 409 so the client
 *     can refetch instead of overwriting someone else's work;
 *   - the new revision is returned in the API payload so clients can chain writes.
 *
 * Writers that omit `expectedRevision` keep the old last-writer-wins behaviour,
 * which keeps the HTTP/tool contracts backward compatible (scripts, older tools).
 */
import type { OfficeDb } from "./db.js";
import {AsyncLocalStorage} from "node:async_hooks";

export const OFFICE_TABLES = ["office_docs", "office_sheets", "office_slides"] as const;
export type OfficeTable = (typeof OFFICE_TABLES)[number];

// Only the gateway installs a listener, scoped to one tool execution.
// A revision observed here is provisional until the tool returns success.
export type OfficeWrite = {table:OfficeTable; id:string; revision:number};
const observer=new AsyncLocalStorage<(db:OfficeDb,write:OfficeWrite)=>void>();
export function observeOfficeWrites<T>(record:(db:OfficeDb,write:OfficeWrite)=>void,run:()=>T):T{
  return observer.run(record,run);
}
export function observeOfficeCreation(db:OfficeDb,table:OfficeTable,id:string,revision:number){
  observer.getStore()?.(db,{table,id,revision});
}

/** 409 error raised when a writer's expected revision is stale. */
export class RevisionConflictError extends Error {
  readonly status = 409 as const;
  readonly code = "revision_conflict" as const;

  constructor(
    readonly table: OfficeTable,
    readonly itemId: string,
    readonly expected: number,
    readonly actual: number,
  ) {
    super(
      `内容已在别处更新（你的版本 ${expected}，当前版本 ${actual}）。请先重新读取最新内容，再基于新版本修改。`,
    );
    this.name = "RevisionConflictError";
  }
}

export function isRevisionConflict(error: unknown): error is RevisionConflictError {
  return error instanceof RevisionConflictError;
}

/** Coerce a DB row revision (legacy rows are 1). */
export function readRevision(row: { revision?: unknown } | undefined): number {
  const value = Number(row?.revision);
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 1;
}

export function currentRevision(db: OfficeDb, table: OfficeTable, id: string): number | undefined {
  const row = db.get<{ revision?: unknown }>(`SELECT revision FROM ${table} WHERE id = ?`, id);
  return row ? readRevision(row) : undefined;
}

/**
 * Validate the optional expected revision. Returns the current revision when no
 * expectation was given; throws RevisionConflictError on a stale expectation.
 * Callers must invoke this *before* writing content (inside their transaction).
 */
export function assertExpectedRevision(
  db: OfficeDb,
  table: OfficeTable,
  id: string,
  expected: number | undefined,
): number {
  const actual = currentRevision(db, table, id);
  if (actual === undefined) throw new Error("内容不存在");
  if (expected !== undefined && expected !== actual) {
    throw new RevisionConflictError(table, id, expected, actual);
  }
  return actual;
}

/** Increment the revision (content write must already be part of the same transaction). */
export function bumpRevision(db: OfficeDb, table: OfficeTable, id: string): number {
  db.run(`UPDATE ${table} SET revision = revision + 1 WHERE id = ?`, id);
  const row = db.get<{ revision?: unknown }>(`SELECT revision FROM ${table} WHERE id = ?`, id);
  const revision=readRevision(row);
  observer.getStore()?.(db,{table,id,revision});
  return revision;
}

/**
 * Check-and-bump helper for mutation handlers:
 *   const revision = claimRevision(db, table, id, expected); // throws 409 if stale
 * ... write content ...
 * commitRevision?  — content and bump must be transactional; see
 * `withRevisionWrite` below for the common pattern.
 */
export function claimRevision(
  db: OfficeDb,
  table: OfficeTable,
  id: string,
  expected: number | undefined,
): number {
  assertExpectedRevision(db, table, id, expected);
  return bumpRevision(db, table, id);
}

/**
 * Run a content write atomically with the revision check + bump.
 * `write` performs the actual UPDATE/INSERT; its result is returned together with
 * the new revision.
 */
export function withRevisionWrite<T>(
  db: OfficeDb,
  table: OfficeTable,
  id: string,
  expected: number | undefined,
  write: () => T,
): { result: T; revision: number } {
  return db.transaction(() => {
    assertExpectedRevision(db, table, id, expected);
    const result = write();
    const revision = bumpRevision(db, table, id);
    return { result, revision };
  });
}

/** Normalize a client-provided revision: positive integer or undefined. */
export function parseExpectedRevision(input: unknown): number | undefined {
  if (input === undefined || input === null || input === "") return undefined;
  if (typeof input === "boolean") return undefined;
  const value = Number(input);
  if (!Number.isFinite(value) || value < 1) return undefined;
  return Math.trunc(value);
}

/**
 * Read `expectedRevision` from a JSON body field, or from the `if-match` /
 * `x-office-revision` HTTP headers (bare number or `"3"`/`W/"3"` forms).
 */
export function readExpectedRevision(req: {
  body?: unknown;
  get?: (name: string) => string | undefined;
}): number | undefined {
  if (req.body && typeof req.body === "object" && !Array.isArray(req.body)) {
    const bodyValue = (req.body as Record<string, unknown>).expectedRevision;
    const parsed = parseExpectedRevision(bodyValue);
    if (parsed !== undefined) return parsed;
  }
  const header = req.get?.("if-match") ?? req.get?.("x-office-revision");
  if (!header) return undefined;
  const cleaned = header.trim().replace(/^W\//i, "").replace(/^"|"$/g, "");
  return parseExpectedRevision(cleaned);
}
