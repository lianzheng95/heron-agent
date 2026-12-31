import { nowIso, uid } from "../clock.js";
import { DOC_EXTRACT_MAX_BYTES } from "../fs-tools.js";
import { digest } from "../quality.js";
import type { OfficeDb } from "./db.js";

type App = "docs" | "sheets" | "slides";
const extensions = { docs: "docx", sheets: "xlsx", slides: "pptx" };
export type ArchiveProof = {
  id: string;
  app: App;
  docId: string;
  revision: number;
  filename: string;
  hash: string;
  bytes: number;
  folderId: string;
  folderName: string;
};

const select = "SELECT a.id,a.app,a.item_id AS docId,a.revision,a.filename,a.sha256 AS hash," +
  "length(a.body) AS bytes,o.folder_id AS folderId,o.title,o.revision AS currentRevision," +
  "f.name AS folderName,f.parent_id AS parentId,a.created_at AS archivedAt";
const owners = " FROM office_archives a JOIN office_archive_owners o ON o.app=a.app AND o.id=a.item_id" +
  " LEFT JOIN office_folders f ON f.id=o.folder_id";

export function listArchives(db: OfficeDb, folderId?: string) {
  const sql = select + owners + (folderId ? " WHERE o.folder_id=?" : "") + " ORDER BY a.created_at DESC,a.id";
  return db.all(sql, ...(folderId ? [folderId] : []));
}

// Only return the stored bytes, never a regenerated export or a workspace path.
export function readArchive(db: OfficeDb, id: string) {
  const row = db.get<ArchiveProof & {body: Uint8Array; currentRevision: number; parentId: string | null}>(
    select + ",a.body" + owners + " WHERE a.id=? AND length(a.body) BETWEEN 1 AND ?", id, DOC_EXTRACT_MAX_BYTES);
  if (!row || !row.filename.toLowerCase().endsWith("." + extensions[row.app]) ||
      /[\\/:"<>|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(row.filename)) return;
  const buffer = Buffer.from(row.body);
  if (digest(buffer) !== row.hash) return;
  return {row, buffer};
}

export function archiveCurrent(db: OfficeDb, proof: ArchiveProof) {
  const row = readArchive(db, proof.id)?.row;
  return !!row && !row.parentId && row.app === proof.app && row.docId === proof.docId &&
    row.folderId === proof.folderId && row.folderName === proof.folderName &&
    row.currentRevision === proof.revision && row.revision === proof.revision &&
    row.hash === proof.hash && row.filename === proof.filename && row.bytes === proof.bytes;
}

export function saveArchive(db: OfficeDb, input: Omit<ArchiveProof, "id">, bytes: Buffer): ArchiveProof {
  return db.transaction(() => {
    const {app, docId, revision, filename, hash} = input;
    const old = db.get<{id: string; filename: string}>(
      "SELECT id,filename FROM office_archives WHERE app=? AND item_id=? AND revision=? AND sha256=?",
      app, docId, revision, hash);
    const proof = {...input, id: old?.id ?? uid("arc"), filename: old?.filename ?? filename};
    if (!old) db.run("INSERT INTO office_archives (id,app,item_id,revision,filename,sha256,body,created_at) VALUES(?,?,?,?,?,?,?,?)",
      proof.id, app, docId, revision, filename, hash, bytes, nowIso());
    if (!archiveCurrent(db, proof)) throw Error("云空间副本回读不一致");
    return proof;
  });
}
