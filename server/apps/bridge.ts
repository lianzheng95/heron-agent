/**
 * 工作台 → 办公套件 的导入桥。
 *
 * 工作台（Workbench）是一次性交付物画布：它保存的 Markdown / CSV / XLSX 产物
 * 本身就是可继续编辑的内容。这个桥把工作台产物「一键沉淀」为在线文档或在线
 * 表格，让交付物从只读文件变成可协作、可继续被 Agent 编辑的活文档。
 *
 * 只读消费既有 `workbench_artifacts` 表，不修改工作台的任何能力；转换复用办公
 * 应用自己的导入器，因此文件格式的兼容性只有一份实现。
 */
import fs from "node:fs";
import path from "node:path";
import type { OfficeDb } from "./db.js";
import type { Store } from "../store.js";
import { createDoc } from "./docs/service.js";
import { createWorkbookFromSheets } from "./sheets/service.js";
import { importCsvSheets, importXlsxSheets } from "./sheets/export.js";
import { cleanText } from "./util.js";

export type WorkbenchImportTarget = "docs" | "sheets";

export interface WorkbenchArtifactView {
  id: string;
  workbenchId: string;
  workbenchName?: string;
  name: string;
  kind: string;
  size: number;
  createdAt: string;
  /** Which office app this artifact can be imported into (null = not importable). */
  importableAs: WorkbenchImportTarget | null;
}

interface ArtifactRow {
  id: string;
  workbench_id: string;
  name: string;
  kind: string;
  size: number;
  path: string;
  created_at: string;
  workbench_name: string | null;
}

const IMPORTABLE: Record<string, WorkbenchImportTarget> = {
  markdown: "docs",
  csv: "sheets",
  xlsx: "sheets",
};

const MAX_XLSX_BYTES = 12 * 1024 * 1024;

function importableAs(kind: string): WorkbenchImportTarget | null {
  return IMPORTABLE[kind] ?? null;
}

/** Workbench artifacts that can become an editable office document. */
export function listImportableArtifacts(store: Store): WorkbenchArtifactView[] {
  const rows = store.db.all<ArtifactRow>(
    `SELECT a.id, a.workbench_id, a.name, a.kind, a.size, a.path, a.created_at, w.name AS workbench_name
       FROM workbench_artifacts a
       LEFT JOIN workbenches w ON w.id = a.workbench_id
      ORDER BY a.created_at DESC
      LIMIT 200`,
  );
  return rows
    .filter((row) => importableAs(row.kind) !== null)
    .map((row) => ({
      id: row.id,
      workbenchId: row.workbench_id,
      ...(row.workbench_name ? { workbenchName: row.workbench_name } : {}),
      name: row.name,
      kind: row.kind,
      size: row.size,
      createdAt: row.created_at,
      importableAs: importableAs(row.kind),
    }));
}

function resolveArtifactFile(store: Store, row: ArtifactRow): string {
  const absolute = path.resolve(store.dir, row.path);
  const root = path.resolve(store.dir, "workbench-files") + path.sep;
  if (!absolute.startsWith(root)) throw new Error("产物路径无效");
  if (!fs.existsSync(absolute)) throw new Error("产物文件不存在（可能已被清理）");
  return absolute;
}

export interface ImportResult {
  app: WorkbenchImportTarget;
  id: string;
  title: string;
  source: { artifactId: string; name: string; kind: string };
}

/** Convert one workbench artifact into an editable online doc / sheet. */
export async function importArtifact(
  store: Store,
  db: OfficeDb,
  artifactId: string,
  options: { title?: string; folderId?: string; allowedTargets?:readonly string[] } = {},
): Promise<ImportResult> {
  const id = cleanText(artifactId, 80);
  if (!id) throw new Error("缺少 artifactId");
  const row = store.db.get<ArtifactRow>(
    `SELECT a.id, a.workbench_id, a.name, a.kind, a.size, a.path, a.created_at, w.name AS workbench_name
       FROM workbench_artifacts a
       LEFT JOIN workbenches w ON w.id = a.workbench_id
      WHERE a.id = ?`,
    id,
  );
  if (!row) throw new Error("工作台产物不存在");
  const target = importableAs(row.kind);
  if(options.allowedTargets&&(!target||!options.allowedTargets.includes(target)))throw new Error("导入目标超出本轮办公范围。");
  if (!target) throw new Error(`「${row.kind}」产物暂不能导入为在线文档或表格（支持 markdown / csv / xlsx）`);
  const file = resolveArtifactFile(store, row);
  const title = cleanText(options.title, 200) || row.name || "导入内容";
  const folderId = cleanText(options.folderId, 80) || undefined;

  if (target === "docs") {
    const markdown = fs.readFileSync(file, "utf8");
    const result = createDoc(db, { title, markdown, folderId });
    if (!result.ok) throw new Error(result.error);
    return {
      app: "docs",
      id: result.item.id,
      title: result.item.title,
      source: { artifactId: row.id, name: row.name, kind: row.kind },
    };
  }

  if (row.kind === "csv") {
    const csv = fs.readFileSync(file, "utf8");
    const sheets = importCsvSheets(csv, cleanText(row.name, 60) || undefined);
    const item = createWorkbookFromSheets(db, { title, folderId }, sheets);
    return {
      app: "sheets",
      id: item.id,
      title: item.title,
      source: { artifactId: row.id, name: row.name, kind: row.kind },
    };
  }

  // xlsx
  const bytes = fs.statSync(file).size;
  if (bytes > MAX_XLSX_BYTES) throw new Error("产物文件过大（超过 12MB），请在工作台重新导出后重试");
  const base64 = fs.readFileSync(file).toString("base64");
  const sheets = await importXlsxSheets(base64);
  const item = createWorkbookFromSheets(db, { title, folderId }, sheets);
  return {
    app: "sheets",
    id: item.id,
    title: item.title,
    source: { artifactId: row.id, name: row.name, kind: row.kind },
  };
}
