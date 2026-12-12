/**
 * Shared Heron Drive folder tree (云空间).
 *
 * All three office apps store `folder_id` on their rows, so the tree, the
 * "move to folder" action and the recycle bin semantics are implemented once.
 * Deleting a folder moves its documents (and nested folders' documents) to the
 * root instead of destroying them — the same safe behaviour a user expects from
 * a drive.
 */
import { nowIso, uid } from "../clock.js";
import type { OfficeDb } from "./db.js";
import type { OfficeFolder } from "./types.js";
import { cleanText } from "./util.js";

interface FolderRow {
  id: string;
  name: string;
  parent_id: string | null;
  created_at: string;
  updated_at: string;
}

const MAX_FOLDER_NAME = 60;
const MAX_FOLDER_DEPTH = 8;

function toFolder(row: FolderRow): OfficeFolder {
  return {
    id: row.id,
    name: row.name,
    ...(row.parent_id ? { parentId: row.parent_id } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listFolders(db: OfficeDb): OfficeFolder[] {
  return db.all<FolderRow>("SELECT * FROM office_folders ORDER BY name COLLATE NOCASE ASC").map(toFolder);
}

export function getFolder(db: OfficeDb, id: string): OfficeFolder | undefined {
  const row = db.get<FolderRow>("SELECT * FROM office_folders WHERE id = ?", id);
  return row ? toFolder(row) : undefined;
}

export function folderExists(db: OfficeDb, id: string | undefined): boolean {
  if (!id) return false;
  return Boolean(db.get<{ id: string }>("SELECT id FROM office_folders WHERE id = ?", id));
}

function depthOf(db: OfficeDb, parentId: string | undefined): number {
  let depth = 0;
  let cursor = parentId;
  const seen = new Set<string>();
  while (cursor && depth < MAX_FOLDER_DEPTH + 1) {
    if (seen.has(cursor)) break;
    seen.add(cursor);
    const row = db.get<{ parent_id: string | null }>("SELECT parent_id FROM office_folders WHERE id = ?", cursor);
    if (!row) break;
    cursor = row.parent_id ?? undefined;
    depth += 1;
  }
  return depth;
}

export type FolderResult = { ok: true; folder: OfficeFolder } | { ok: false; error: string };

export function createFolder(
  db: OfficeDb,
  input: { name?: unknown; parentId?: unknown },
): FolderResult {
  const name = cleanText(input.name, MAX_FOLDER_NAME);
  if (!name) return { ok: false, error: "文件夹名称不能为空" };
  const parentId = cleanText(input.parentId, 80) || undefined;
  if (parentId && !folderExists(db, parentId)) return { ok: false, error: "父文件夹不存在" };
  if (depthOf(db, parentId) >= MAX_FOLDER_DEPTH) return { ok: false, error: "文件夹层级过深" };
  const now = nowIso();
  const folder: OfficeFolder = { id: uid("fld"), name, ...(parentId ? { parentId } : {}), createdAt: now, updatedAt: now };
  db.run(
    "INSERT INTO office_folders (id, name, parent_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    folder.id,
    folder.name,
    folder.parentId ?? null,
    folder.createdAt,
    folder.updatedAt,
  );
  return { ok: true, folder };
}

export function updateFolder(
  db: OfficeDb,
  id: string,
  patch: { name?: unknown; parentId?: unknown },
): FolderResult {
  const current = getFolder(db, id);
  if (!current) return { ok: false, error: "文件夹不存在" };
  let name = current.name;
  if (patch.name !== undefined) {
    name = cleanText(patch.name, MAX_FOLDER_NAME);
    if (!name) return { ok: false, error: "文件夹名称不能为空" };
  }
  let parentId = current.parentId;
  if (patch.parentId !== undefined) {
    const next = cleanText(patch.parentId, 80) || undefined;
    if (next === id) return { ok: false, error: "文件夹不能移动到自身" };
    if (next && !folderExists(db, next)) return { ok: false, error: "父文件夹不存在" };
    // Reject cycles: the new parent must not be a descendant of this folder.
    let cursor = next;
    const seen = new Set<string>();
    while (cursor) {
      if (cursor === id) return { ok: false, error: "文件夹不能移动到自己的子文件夹" };
      if (seen.has(cursor)) break;
      seen.add(cursor);
      const row = db.get<{ parent_id: string | null }>("SELECT parent_id FROM office_folders WHERE id = ?", cursor);
      cursor = row?.parent_id ?? undefined;
    }
    parentId = next;
  }
  const updatedAt = nowIso();
  db.run("UPDATE office_folders SET name = ?, parent_id = ?, updated_at = ? WHERE id = ?", name, parentId ?? null, updatedAt, id);
  return { ok: true, folder: { ...current, name, ...(parentId ? { parentId } : { parentId: undefined }), updatedAt } };
}

/**
 * Delete a folder subtree. Documents inside are moved to the drive root; nothing
 * is silently destroyed.
 */
export function deleteFolder(db: OfficeDb, id: string): { ok: true; removed: string[]; movedItems: number } | { ok: false; error: string } {
  if (!getFolder(db, id)) return { ok: false, error: "文件夹不存在" };
  const removed: string[] = [];
  const queue = [id];
  const seen = new Set<string>();
  while (queue.length) {
    const current = queue.shift()!;
    if (seen.has(current)) continue;
    seen.add(current);
    removed.push(current);
    for (const child of db.all<{ id: string }>("SELECT id FROM office_folders WHERE parent_id = ?", current)) {
      queue.push(child.id);
    }
  }
  let movedItems = 0;
  db.transaction(() => {
    for (const folderId of removed) {
      for (const table of ["office_docs", "office_sheets", "office_slides"]) {
        const result = db.run(`UPDATE ${table} SET folder_id = NULL, updated_at = ? WHERE folder_id = ?`, nowIso(), folderId);
        movedItems += result.changes;
      }
    }
    for (const folderId of removed) db.run("DELETE FROM office_folders WHERE id = ?", folderId);
  });
  return { ok: true, removed, movedItems };
}
