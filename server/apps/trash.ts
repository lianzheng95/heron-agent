/**
 * 跨应用回收站（Batch 11，v0.26.0）。
 *
 * 三个办公应用各自早就有「移入回收站 / 恢复 / 彻底删除」的服务函数，但用户面对
 * 的是一个套件、一份数据：文档在文档应用、表格在表格应用、演示在演示应用，清理
 * 回收站时不该来回切三个 tab。本模块把三张同构表（office_docs / office_sheets /
 * office_slides）的 `trashed = 1` 行合并成统一视图，并提供批量恢复 / 批量彻底删除。
 *
 * 设计约束：
 *   - 复用各应用自己的服务函数（restoreDoc / restoreSheet / restoreDeck、
 *     deleteDoc / deleteSheet / deleteDeck），因此 revision 递增、文档子页面提升、
 *     表格版本/评论级联清理、演示评论级联清理等语义只有一份实现；
 *   - 批量操作「部分失败不影响其他项」：每一项单独 try/catch，返回逐项失败原因；
 *   - 只操作 `trashed = 1` 的行：恢复与彻底删除都先校验状态，避免误删活跃内容；
 *   - db 是每用户独立的 office.db，天然按用户隔离，不需要额外鉴权。
 */
import type { OfficeDb } from "./db.js";
import { deleteDoc, restoreDoc } from "./docs/service.js";
import { deleteSheet, restoreSheet } from "./sheets/service.js";
import { deleteDeck, restoreDeck } from "./slides/service.js";
import type { OfficeAppId } from "./types.js";
import { cleanText, intValue, objectBody, parseJson } from "./util.js";

export const TRASH_APP_IDS = ["docs", "sheets", "slides"] as const satisfies readonly OfficeAppId[];

export const TRASH_APP_LABELS: Record<OfficeAppId, string> = {
  docs: "文档",
  sheets: "表格",
  slides: "演示",
};

export const TRASH_APP_ICONS: Record<OfficeAppId, string> = {
  docs: "📄",
  sheets: "📊",
  slides: "🖼️",
};

const TRASH_TABLES: Record<OfficeAppId, string> = {
  docs: "office_docs",
  sheets: "office_sheets",
  slides: "office_slides",
};

const APP_ORDER: Record<OfficeAppId, number> = { docs: 0, sheets: 1, slides: 2 };

/** 默认分页 50，与前端列表一致；上限 200，避免一次拉全量超大回收站。 */
export const DEFAULT_TRASH_LIMIT = 50;
export const MAX_TRASH_LIMIT = 200;
/** 单次批量恢复 / 彻底删除的最大条目数。 */
export const MAX_TRASH_BATCH = 200;

const ROW_COLUMNS = "id, title, folder_id, icon, trashed, trashed_at, updated_at, text_content, content_json";

/** 合并视图里的一条回收站条目（与 OfficeItemSummary 保持相近的字段名）。 */
export interface TrashItem {
  app: OfficeAppId;
  id: string;
  title: string;
  icon: string;
  /** 移入回收站的时间；旧数据缺失时回退到 updatedAt。 */
  trashedAt: string;
  updatedAt: string;
  preview?: string;
  folderId?: string;
  meta?: Record<string, unknown>;
}

export interface TrashCounts {
  docs: number;
  sheets: number;
  slides: number;
}

export interface TrashListOptions {
  app?: OfficeAppId;
  limit?: number;
  offset?: number;
}

export interface TrashListResult {
  items: TrashItem[];
  /** 当前筛选下的总条数（用于分页）；`counts` 始终是全部应用的计数。 */
  total: number;
  counts: TrashCounts;
}

export interface TrashFailure {
  app: string;
  id: string;
  error: string;
}

export interface TrashRestoreResult {
  ok: true;
  restored: number;
  failed: TrashFailure[];
  /** 实际恢复的条目快照（标题/时间来自操作前的行，便于 Agent/HTTP 回执）。 */
  items: TrashItem[];
}

export interface TrashDeleteResult {
  ok: true;
  deleted: number;
  failed: TrashFailure[];
  items: TrashItem[];
}

/** 批量操作入参的最小单位：`{app, id}`。app 允许是原始字符串，便于逐项报错。 */
export interface TrashEntry {
  app: string;
  id: string;
}

export type TrashEntryParse = { ok: true; entries: TrashEntry[] } | { ok: false; error: string };

interface TrashRow {
  id: string;
  title: string;
  folder_id: string | null;
  icon: string | null;
  trashed: number;
  trashed_at: string | null;
  updated_at: string;
  text_content: string | null;
  content_json: string;
  /** 仅文档表有该列；其他应用的行上为 undefined。 */
  word_count?: number;
}

function selectColumns(app: OfficeAppId): string {
  return app === "docs" ? `${ROW_COLUMNS}, word_count` : ROW_COLUMNS;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message || "操作失败";
  const text = String(error ?? "").trim();
  return text || "操作失败";
}

function previewOf(text: string | null): string | undefined {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, 120) : undefined;
}

/** 应用专属的小统计，供列表行右侧与 Agent 摘要使用（只解析一次 JSON）。 */
function metaOf(app: OfficeAppId, row: TrashRow): Record<string, unknown> {
  if (app === "docs") return { words: Number(row.word_count ?? 0) };
  const content = parseJson<Record<string, unknown>>(row.content_json, {});
  if (app === "sheets") {
    return { sheets: Array.isArray(content.sheets) ? content.sheets.length : 0 };
  }
  return { slides: Array.isArray(content.slides) ? content.slides.length : 0 };
}

function toTrashItem(app: OfficeAppId, row: TrashRow): TrashItem {
  const preview = previewOf(row.text_content);
  return {
    app,
    id: row.id,
    title: row.title,
    icon: row.icon || TRASH_APP_ICONS[app],
    trashedAt: row.trashed_at || row.updated_at,
    updatedAt: row.updated_at,
    ...(preview ? { preview } : {}),
    ...(row.folder_id ? { folderId: row.folder_id } : {}),
    meta: metaOf(app, row),
  };
}

/** 排序：最近删除的在前；时间相同按应用固定顺序 + id 保证分页稳定。 */
export function compareTrashItems(a: TrashItem, b: TrashItem): number {
  const aTime = a.trashedAt || a.updatedAt;
  const bTime = b.trashedAt || b.updatedAt;
  if (aTime !== bTime) return bTime.localeCompare(aTime);
  if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
  const byApp = APP_ORDER[a.app] - APP_ORDER[b.app];
  if (byApp !== 0) return byApp;
  return a.id.localeCompare(b.id);
}

export function normalizeTrashApp(value: unknown): OfficeAppId | undefined {
  const text = cleanText(value, 20);
  return text === "docs" || text === "sheets" || text === "slides" ? text : undefined;
}

export function normalizeTrashLimit(value: unknown): number {
  return intValue(value, DEFAULT_TRASH_LIMIT, 1, MAX_TRASH_LIMIT);
}

export function normalizeTrashOffset(value: unknown): number {
  return intValue(value, 0, 0, 1_000_000);
}

/** 合并三个应用的回收站，按 trashedAt 倒序分页；counts 与筛选无关。 */
export function listTrash(db: OfficeDb, options: TrashListOptions = {}): TrashListResult {
  const counts: TrashCounts = {
    docs: db.count(TRASH_TABLES.docs, "trashed = 1"),
    sheets: db.count(TRASH_TABLES.sheets, "trashed = 1"),
    slides: db.count(TRASH_TABLES.slides, "trashed = 1"),
  };
  const apps: readonly OfficeAppId[] = options.app ? [options.app] : TRASH_APP_IDS;
  const items: TrashItem[] = [];
  for (const app of apps) {
    const rows = db.all<TrashRow>(`SELECT ${selectColumns(app)} FROM ${TRASH_TABLES[app]} WHERE trashed = 1`);
    for (const row of rows) items.push(toTrashItem(app, row));
  }
  items.sort(compareTrashItems);
  const limit = options.limit === undefined ? DEFAULT_TRASH_LIMIT : intValue(options.limit, DEFAULT_TRASH_LIMIT, 1, MAX_TRASH_LIMIT);
  const offset = options.offset === undefined ? 0 : intValue(options.offset, 0, 0, 1_000_000);
  return { items: items.slice(offset, offset + limit), total: items.length, counts };
}

function dedupeEntries(entries: readonly TrashEntry[]): TrashEntry[] {
  const seen = new Set<string>();
  const unique: TrashEntry[] = [];
  for (const entry of entries) {
    const key = `${entry.app}\u0000${entry.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  return unique;
}

/**
 * 解析批量操作入参：`{items:[{app,id}]}` 或 `{app,id}`。
 *
 * 条目本身的合法性（未知 app / 缺 id）不在这里拒绝，而是留给逐项结果报告，
 * 这样「批量里混了一个坏条目」不会让整批失败。
 */
export function parseTrashEntries(input: unknown): TrashEntryParse {
  const body = objectBody(input);
  if (body.items !== undefined) {
    if (!Array.isArray(body.items)) return { ok: false, error: "items 必须是数组" };
    if (!body.items.length) return { ok: false, error: "items 不能为空" };
    if (body.items.length > MAX_TRASH_BATCH) {
      return { ok: false, error: `一次最多处理 ${MAX_TRASH_BATCH} 项` };
    }
    const entries: TrashEntry[] = body.items.map((raw) => {
      const item = objectBody(raw);
      return { app: cleanText(item.app, 20), id: cleanText(item.id, 80) };
    });
    return { ok: true, entries: dedupeEntries(entries) };
  }
  const app = cleanText(body.app, 20);
  const id = cleanText(body.id, 80);
  if (app || id) {
    if (!app) return { ok: false, error: "缺少 app" };
    if (!id) return { ok: false, error: "缺少 id" };
    return { ok: true, entries: [{ app, id }] };
  }
  return { ok: false, error: "缺少 items（批量）或 app + id（单项）" };
}

type FoundTrashRow = { ok: true; app: OfficeAppId; row: TrashRow } | { ok: false; error: string };

/** 查一行并校验「存在且在回收站」，所有批量动作都先走这里，防止误伤活跃内容。 */
function findTrashedRow(db: OfficeDb, appText: string, idText: string): FoundTrashRow {
  const app = normalizeTrashApp(appText);
  if (!app) return { ok: false, error: "app 必须是 docs / sheets / slides" };
  const id = cleanText(idText, 80);
  if (!id) return { ok: false, error: "缺少内容 id" };
  const row = db.get<TrashRow>(`SELECT ${selectColumns(app)} FROM ${TRASH_TABLES[app]} WHERE id = ?`, id);
  if (!row) return { ok: false, error: "内容不存在（可能已被彻底删除）" };
  if (row.trashed !== 1) return { ok: false, error: "不在回收站中" };
  return { ok: true, app, row };
}

/**
 * 批量恢复。逐项调用各应用的恢复服务（revision 递增等语义与单应用端点一致）；
 * 不存在 / 不在回收站 / 服务报错的条目进入 `failed`，不影响其他条目。
 */
export function restoreTrash(db: OfficeDb, entries: readonly TrashEntry[]): TrashRestoreResult {
  const failed: TrashFailure[] = [];
  const restored: TrashItem[] = [];
  for (const entry of dedupeEntries(entries)) {
    if (!entry.app && !entry.id) {
      failed.push({ app: entry.app, id: entry.id, error: "条目格式无效（需要 {app,id}）" });
      continue;
    }
    const found = findTrashedRow(db, entry.app, entry.id);
    if (!found.ok) {
      failed.push({ app: entry.app, id: entry.id, error: found.error });
      continue;
    }
    try {
      if (found.app === "docs") {
        const result = restoreDoc(db, found.row.id);
        if (!result.ok) throw new Error(result.error);
      } else if (found.app === "sheets") {
        restoreSheet(db, found.row.id);
      } else {
        restoreDeck(db, found.row.id);
      }
      restored.push(toTrashItem(found.app, found.row));
    } catch (error) {
      failed.push({ app: entry.app, id: entry.id, error: errorText(error) });
    }
  }
  return { ok: true, restored: restored.length, failed, items: restored };
}

/**
 * 批量彻底删除（不可逆）。只接受回收站中的行；删除时复用各应用的 delete 服务，
 * 让版本 / 评论等关联数据按应用自己的规则级联清理。
 */
export function deleteTrash(db: OfficeDb, entries: readonly TrashEntry[]): TrashDeleteResult {
  const failed: TrashFailure[] = [];
  const deleted: TrashItem[] = [];
  for (const entry of dedupeEntries(entries)) {
    if (!entry.app && !entry.id) {
      failed.push({ app: entry.app, id: entry.id, error: "条目格式无效（需要 {app,id}）" });
      continue;
    }
    const found = findTrashedRow(db, entry.app, entry.id);
    if (!found.ok) {
      failed.push({ app: entry.app, id: entry.id, error: found.error });
      continue;
    }
    try {
      if (found.app === "docs") {
        const result = deleteDoc(db, found.row.id);
        if (!result.ok) throw new Error(result.error);
      } else if (found.app === "sheets") {
        deleteSheet(db, found.row.id, true);
      } else {
        deleteDeck(db, found.row.id, true);
      }
      deleted.push(toTrashItem(found.app, found.row));
    } catch (error) {
      failed.push({ app: entry.app, id: entry.id, error: errorText(error) });
    }
  }
  return { ok: true, deleted: deleted.length, failed, items: deleted };
}

/** 供 Agent 工具在批量动作后生成中文摘要：`文档 2 / 表格 1 / 演示 0`。 */
export function summarizeTrashCounts(counts: TrashCounts): string {
  return `文档 ${counts.docs} / 表格 ${counts.sheets} / 演示 ${counts.slides}`;
}
