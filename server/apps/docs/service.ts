/**
 * 在线文档服务层：所有读写都收口在这里。
 *
 * 设计要点：
 *   - 每个写操作都在一个 `officeDb.transaction()` 里完成，`updated_at` 与
 *     `text_content` / `word_count` 由 `persistContent()` 统一维护，列表与
 *     跨应用搜索永远看到一致的索引；
 *   - 自动版本策略也在这里：内容变化后若距上一版超过 5 分钟、或调用方显式
 *     要求（`recordVersion`），自动存一版，只保留最近 50 版；
 *   - 错误一律返回中文、可操作的 `{ status, code, error }`，HTTP 路由与
 *     Agent 工具共用同一份语义。
 */
import { nowIso, uid } from "../../clock.js";
import type { Store } from "../../store.js";
import { folderExists } from "../folders.js";
import type { OfficeAppStats, OfficeItemSummary, OfficeSearchHit } from "../types.js";
import type { OfficeDb } from "../db.js";
import { assertExpectedRevision, parseExpectedRevision, readRevision, withRevisionWrite } from "../revision.js";
import { boolValue, cleanText, intValue, optionalBool, rawText, snippetFor, textMatches } from "../util.js";
import {
  type CommentAttachment,
  type CommentRichTextSegment,
  type DocBlock,
  type DocContent,
  type DocIconPosition,
  type DocIconSize,
  type DocPage,
  type DocPageSetup,
  type DocStats,
  type ImageCommentAnchor,
  COMMENT_ATTACHMENT_MIMES,
  DOC_ICON_POSITIONS,
  DOC_ICON_SIZES,
  MAX_BLOCKS,
  MAX_COMMENT,
  MAX_COMMENT_ATTACHMENT_SIZE,
  MAX_COMMENT_ATTACHMENTS,
  MAX_COMMENT_RAW,
  MAX_PAGE_DEPTH,
  blockCount,
  clearDocLock,
  cloneBlockTree,
  commentAttachmentMimeFromUrl,
  countBlockTree,
  countWords,
  docStats,
  effectivePageSetup,
  extractText,
  findBlock,
  insertBlockList,
  isDocLocked,
  moveBlockInTree,
  normalizeDocContent,
  normalizePage,
  normalizePageSetup,
  normalizeSpans,
  parseCommentAttachmentDataUrl,
  parseCommentAttachments,
  parseCommentRichText,
  parseImageCommentAnchor,
  previewOf,
  readDocContent,
  removeBlock,
  replaceBlockInTree,
  resolveDocPage,
  sanitizeAttachmentName,
  sanitizeCommentAttachment,
  sanitizeCommentAttachmentUrl,
  sanitizeImageCommentAnchor,
  sanitizeParentId,
  sanitizeStartPage,
  sanitizeTreeOrder,
  summarizeContent,
  walkBlocks,
} from "./model.js";
import { markdownToBlocks, splitMarkdownTitle } from "./markdown.js";
import {
  type DiffSide,
  type DocDiffSummary,
  type BlockDiff,
  diffDocContents,
} from "./diff.js";
import {
  ancestorChainOf,
  buildDocTree,
  checkPageMove,
  compareTreeSiblings,
  nextTreeOrder,
  sortTreeSiblings,
  subtreeHeightOf,
  type PageTreeNode,
  type SortablePageItem,
} from "./tree.js";
import { DocxImportError, parseDocx, readDocxInput, type ParsedDocx } from "./import-docx.js";
import { readImageUpload, saveImageUpload, uploadNameFromUrl } from "./uploads.js";

export const DOCS_TABLE = "office_docs";
export const MAX_TITLE = 200;
export const MAX_MARKDOWN = 500_000;
// Batch 7：评论正文上限移到 model.ts（2,000 → 4,000，容纳 @提及 token），这里保持导出兼容。
export { MAX_COMMENT };
export const KEEP_VERSIONS = 50;
export const AUTO_VERSION_MS = 5 * 60_000;
export const DEFAULT_TITLE = "未命名文档";

export interface DocsItem extends OfficeItemSummary {
  app: "docs";
  cover?: string;
  trashed: boolean;
  trashedAt?: string;
  words: number;
  blockCount: number;
  versionCount?: number;
  commentCount?: number;
  resolvedCommentCount?: number;
  /** 父页面 id（Batch 3 页面树）；根页面没有该字段。 */
  parentId?: string;
  /** 同父级排序号（Batch 9 页面树拖拽排序）；旧文档没有该字段 = 按更新时间倒序。 */
  treeOrder?: number;
  /** 文档锁定（Batch 4）：锁定时正文只读，需先解锁才能修改内容。 */
  locked?: boolean;
}

/** 子页面节点（Batch 9 `GET /docs/:id/subpages?depth=2`）：子页面列表块可显示两层。 */
export interface DocSubpageNode extends DocsItem {
  children?: DocSubpageNode[];
}

/** 页面树节点（列表项 + 层级 + 子页面），`GET /docs/tree` 的返回元素。 */
export type DocTreeNode = DocsItem & {
  /** 根页面为 1，子页面递增。 */
  depth: number;
  children: DocTreeNode[];
};

/** 父页面解析结果：非法（不存在 / 自身 / 成环 / 超深 / 回收站）时按根页面处理并给 warning。 */
interface ParentResolution {
  parentId?: string;
  warnings: string[];
}

export interface DocRow {
  id: string;
  title: string;
  folder_id: string | null;
  icon: string | null;
  cover: string | null;
  starred: number;
  trashed: number;
  trashed_at: string | null;
  content_json: string;
  text_content: string;
  word_count: number;
  /** Optimistic-concurrency version (legacy rows default to 1). */
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface DocComment {
  id: string;
  docId: string;
  /** 根评论为空；回复指向它所属的根评论。 */
  parentId?: string;
  blockId?: string;
  anchorText?: string;
  /**
   * 图片区域锚点（Batch 6）：`{blockId, rect:{x,y,w,h}}`，rect 为相对图片显示区域的
   * 0–1 比例。根评论可带；回复自动继承根评论锚点。旧评论没有该字段照常工作。
   */
  anchor?: ImageCommentAnchor;
  /**
   * 评论图片附件（Batch 8）：≤4 张、单张 ≤5MB 的本地图片（url 为 `/api/office/files/…`）。
   * 旧评论没有 attachments_json 照常工作（返回时无该字段）。
   */
  attachments?: CommentAttachment[];
  author: string;
  /**
   * 评论正文（Batch 14 起是**受限 Markdown 子集**：`**粗**` / `*斜*` / `~~删~~` / `` `代码` ``
   * / `[文字](https://…)` / 换行，与 @提及 token 共存；旧纯文本评论照常解析）。存储保持
   * Markdown 原文，读取时由 `parseCommentRichText` 统一解析。
   */
  body: string;
  /**
   * 评论正文的富文本片段（Batch 14，GET / 评论写响应都返回）：`text` / `bold` / `italic` /
   * `strike` / `code` / `link` / `mention`。前端按片段渲染（不用 innerHTML）；旧客户端可忽略。
   */
  segments?: CommentRichTextSegment[];
  resolved: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 评论线程：根评论 + 其直接回复（不支持多级回复）。 */
export interface DocCommentThread extends DocComment {
  replies: DocComment[];
}

/**
 * 评论回复串 / 图片区域锚点的幂等迁移：`office_doc_comments.parent_id`（Round 2）、
 * `anchor_json`（Batch 6，图片区域评论）与 `attachments_json`（Batch 8，评论图片附件）
 * 都由本模块在首次访问评论时按 PRAGMA 检查后 `ALTER TABLE ADD COLUMN` 补齐（Foundation
 * 的建表 SQL 不允许改动）。只在真正访问评论时才检查，避免挂载路由就打开每用户 office.db
 * （Windows 句柄问题）。同一连接只迁移一次；旧库缺列时后续 SQL 会给出更具体的错误，不在此处抛。
 */
const commentSchemaReady = new WeakSet<object>();

export function ensureCommentThreadSchema(db: OfficeDb): void {
  const key = db as unknown as object;
  if (commentSchemaReady.has(key)) return;
  try {
    const columns = db.all<{ name: string }>("PRAGMA table_info(office_doc_comments)");
    if (columns.length && !columns.some((column) => column.name === "parent_id")) {
      db.exec("ALTER TABLE office_doc_comments ADD COLUMN parent_id TEXT");
    }
    if (columns.length && !columns.some((column) => column.name === "anchor_json")) {
      db.exec("ALTER TABLE office_doc_comments ADD COLUMN anchor_json TEXT");
    }
    if (columns.length && !columns.some((column) => column.name === "attachments_json")) {
      db.exec("ALTER TABLE office_doc_comments ADD COLUMN attachments_json TEXT");
    }
    db.exec(
      "CREATE INDEX IF NOT EXISTS office_doc_comments_parent ON office_doc_comments (doc_id, parent_id, created_at)",
    );
  } catch {
    // 表不存在/旧库异常时保持静默：后续 SQL 会给出更具体的错误，恢复串仍可用。
  }
  commentSchemaReady.add(key);
}

export interface DocVersionMeta {
  id: string;
  docId: string;
  title: string;
  label?: string;
  createdAt: string;
  size: number;
}

export type ServiceFail = { ok: false; status: number; code: string; error: string };
export type ServiceResult<T extends object = object> = ({ ok: true } & T) | ServiceFail;

export function serviceFail(status: number, error: string, code = "bad_request"): ServiceFail {
  return { ok: false, status, code, error };
}

const SELECT_COLUMNS =
  "id, title, folder_id, icon, cover, starred, trashed, trashed_at, content_json, text_content, word_count, revision, created_at, updated_at";

/** Optional optimistic-concurrency expectation from an HTTP body or tool arg. */
function expectedOf(input: { expectedRevision?: unknown } | undefined): number | undefined {
  return parseExpectedRevision(input?.expectedRevision);
}

function failNotFound(): ServiceFail {
  return serviceFail(404, "文档不存在", "not_found");
}

/** 锁定只读态的中文 403（HTTP 与 Agent 工具共用）。 */
export function lockedFail(): ServiceFail {
  return serviceFail(
    403,
    "文档已锁定（只读），无法修改正文；请先解锁（PATCH locked:false），或带 forceUnlock:true 强制解锁后写入",
    "locked",
  );
}

/**
 * 正文写操作守卫（Batch 4）：锁定文档拒绝内容写，返回 403 `locked`；
 * 显式 `forceUnlock:true` 时先解除锁定再继续本次写入（内容对象上的 lock 被清除，
 * 随本次保存一起落库）。评论 / 版本列表 / 导出 / 复制不经过此守卫。
 */
function lockGuard(content: DocContent, forceUnlock: unknown): ServiceFail | undefined {
  if (!isDocLocked(content)) return undefined;
  if (boolValue(forceUnlock)) {
    clearDocLock(content);
    return undefined;
  }
  return lockedFail();
}

/** `PATCH /docs/:id {locked}`：锁定时也允许（解锁 / 再加锁都走元信息通道）。 */
function applyLockMeta(content: DocContent, raw: unknown): void {
  const lock = raw === null ? false : boolValue(raw);
  if (lock) {
    content.meta = { ...(content.meta ?? {}), lock: true };
  } else {
    clearDocLock(content);
  }
}

function applyIconMeta(content: DocContent, rawSize: unknown, rawPosition: unknown): void {
  if (rawSize !== undefined) {
    const size = (DOC_ICON_SIZES as readonly string[]).includes(String(rawSize)) ? (rawSize as DocIconSize) : undefined;
    if (size) content.meta = { ...(content.meta ?? {}), iconSize: size };
    else if (content.meta) delete content.meta.iconSize;
  }
  if (rawPosition !== undefined) {
    const position = (DOC_ICON_POSITIONS as readonly string[]).includes(String(rawPosition))
      ? (rawPosition as DocIconPosition)
      : undefined;
    if (position) content.meta = { ...(content.meta ?? {}), iconPosition: position };
    else if (content.meta) delete content.meta.iconPosition;
  }
  if (content.meta && !Object.keys(content.meta).length) delete content.meta;
}

/** 封面：`#hex` 纯色 / 渐变 / 远程 http(s) 图片 / 本应用上传图片（`/api/office/files/<name>`）。 */
const COVER_UPLOAD_PATH_RE = /^\/api\/office\/files\/[A-Za-z0-9_-]{1,80}\.[A-Za-z0-9]{1,8}$/i;

function sanitizeCover(value: unknown): string | null {
  const cover = rawText(value, 300).trim();
  if (!cover) return null;
  if (/^#[0-9a-fA-F]{3,8}$/.test(cover)) return cover;
  if (/^(linear|radial)-gradient\([#%(),.\w\s-]{1,250}\)$/i.test(cover)) return cover;
  if (/^https?:\/\/[^\s"'<>]{1,240}$/i.test(cover)) return cover;
  if (COVER_UPLOAD_PATH_RE.test(cover)) return cover;
  return null;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

// ------------------------------------------------------------------- mapping

export function getDocRow(db: OfficeDb, id: string): DocRow | undefined {
  if (!id) return undefined;
  return db.get<DocRow>(`SELECT ${SELECT_COLUMNS} FROM ${DOCS_TABLE} WHERE id = ?`, id);
}

export function toDocsItem(row: DocRow): DocsItem {
  const content = readDocContent(row.content_json);
  const blocks = blockCount(content);
  const parentId = sanitizeParentId(content.parentId);
  const treeOrder = sanitizeTreeOrder(content.treeOrder);
  return {
    id: row.id,
    app: "docs",
    title: row.title,
    ...(row.icon ? { icon: row.icon } : {}),
    ...(row.cover ? { cover: row.cover } : {}),
    ...(parentId ? { parentId } : {}),
    ...(treeOrder !== undefined ? { treeOrder } : {}),
    ...(isDocLocked(content) ? { locked: true } : {}),
    starred: row.starred === 1,
    ...(row.folder_id ? { folderId: row.folder_id } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: readRevision(row),
    ...(row.text_content ? { preview: previewOf(row.text_content) } : {}),
    trashed: row.trashed === 1,
    ...(row.trashed_at ? { trashedAt: row.trashed_at } : {}),
    words: row.word_count,
    blockCount: blocks,
    // Batch 11：译文副本在列表里显示「译文」徽标（来源 / 目标语言 / 时间随 meta 下发）。
    meta: {
      words: row.word_count,
      blocks,
      ...(content.meta?.translatedFrom ? { translatedFrom: content.meta.translatedFrom } : {}),
    },
  };
}

function countRawBlocks(raw: unknown): number {
  if (!Array.isArray(raw)) return 0;
  let count = 0;
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    count += 1;
    const children = (item as Record<string, unknown>).children;
    if (Array.isArray(children)) count += countRawBlocks(children);
  }
  return count;
}

function persistContent(
  db: OfficeDb,
  id: string,
  content: DocContent,
  options: { title?: string } = {},
): { text: string; words: number; blocks: number } {
  const text = extractText(content);
  const words = countWords(text);
  const blocks = blockCount(content);
  const now = nowIso();
  if (options.title !== undefined) {
    db.run(
      `UPDATE ${DOCS_TABLE} SET title = ?, content_json = ?, text_content = ?, word_count = ?, updated_at = ? WHERE id = ?`,
      options.title,
      JSON.stringify(content),
      text,
      words,
      now,
      id,
    );
  } else {
    db.run(
      `UPDATE ${DOCS_TABLE} SET content_json = ?, text_content = ?, word_count = ?, updated_at = ? WHERE id = ?`,
      JSON.stringify(content),
      text,
      words,
      now,
      id,
    );
  }
  return { text, words, blocks };
}

// ------------------------------------------------------------------ versions

interface VersionRow {
  id: string;
  doc_id: string;
  title: string;
  content_json: string;
  label: string | null;
  created_at: string;
}

function toVersionMeta(row: VersionRow): DocVersionMeta {
  return {
    id: row.id,
    docId: row.doc_id,
    title: row.title,
    ...(row.label ? { label: row.label } : {}),
    createdAt: row.created_at,
    size: row.content_json.length,
  };
}

function pruneVersions(db: OfficeDb, docId: string): void {
  db.run(
    `DELETE FROM office_doc_versions WHERE doc_id = ? AND id NOT IN (
       SELECT id FROM office_doc_versions WHERE doc_id = ? ORDER BY created_at DESC, id DESC LIMIT ?
     )`,
    docId,
    docId,
    KEEP_VERSIONS,
  );
}

function insertVersion(db: OfficeDb, row: DocRow, label: string): string {
  const id = uid("dver");
  db.run(
    "INSERT INTO office_doc_versions (id, doc_id, title, content_json, label, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    row.id,
    row.title,
    row.content_json,
    cleanText(label, 100) || undefined,
    nowIso(),
  );
  pruneVersions(db, row.id);
  return id;
}

/** 自动版本：距上一版超过 5 分钟，或调用方显式要求。 */
function autoVersionIfNeeded(
  db: OfficeDb,
  row: DocRow,
  force: boolean,
  label = "自动保存",
): { versioned: boolean; versionId?: string } {
  const last = db.get<{ created_at: string }>(
    "SELECT created_at FROM office_doc_versions WHERE doc_id = ? ORDER BY created_at DESC LIMIT 1",
    row.id,
  );
  const lastAt = last ? Date.parse(last.created_at) : 0;
  const due = force || !last || Date.now() - lastAt > AUTO_VERSION_MS;
  if (!due) return { versioned: false };
  return { versioned: true, versionId: insertVersion(db, row, label) };
}

export function listVersions(
  db: OfficeDb,
  docId: string,
  limit = KEEP_VERSIONS,
): ServiceResult<{ versions: DocVersionMeta[] }> {
  const row = getDocRow(db, docId);
  if (!row) return failNotFound();
  const rows = db.all<VersionRow>(
    "SELECT * FROM office_doc_versions WHERE doc_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
    docId,
    intValue(limit, KEEP_VERSIONS, 1, KEEP_VERSIONS),
  );
  return { ok: true, versions: rows.map(toVersionMeta) };
}

export function createVersion(
  db: OfficeDb,
  docId: string,
  input: { label?: unknown; expectedRevision?: unknown } = {},
): ServiceResult<{ version: DocVersionMeta; revision: number }> {
  const row = getDocRow(db, docId);
  if (!row) return failNotFound();
  const label = cleanText(input.label, 100) || "手动保存";
  const write = withRevisionWrite(db, DOCS_TABLE, docId, expectedOf(input), () => {
    const fresh = getDocRow(db, docId)!;
    return insertVersion(db, fresh, label);
  });
  const created = db.get<VersionRow>("SELECT * FROM office_doc_versions WHERE id = ?", write.result);
  if (!created) return serviceFail(500, "保存版本失败", "version_failed");
  return { ok: true, version: toVersionMeta(created), revision: write.revision };
}

export function getVersion(
  db: OfficeDb,
  docId: string,
  versionId: string,
): ServiceResult<{ version: DocVersionMeta; content: DocContent }> {
  const row = getDocRow(db, docId);
  if (!row) return failNotFound();
  const version = db.get<VersionRow>("SELECT * FROM office_doc_versions WHERE id = ? AND doc_id = ?", versionId, docId);
  if (!version) return serviceFail(404, "版本不存在", "version_not_found");
  return { ok: true, version: toVersionMeta(version), content: readDocContent(version.content_json) };
}

export function restoreVersion(
  db: OfficeDb,
  docId: string,
  versionId: string,
  expectedRevision?: unknown,
  forceUnlock?: unknown,
): ServiceResult<{ item: DocsItem; content: DocContent; version: DocVersionMeta; revision: number }> {
  const row = getDocRow(db, docId);
  if (!row) return failNotFound();
  const version = db.get<VersionRow>("SELECT * FROM office_doc_versions WHERE id = ? AND doc_id = ?", versionId, docId);
  if (!version) return serviceFail(404, "版本不存在", "version_not_found");
  // Batch 4：版本恢复是正文写，锁定文档同样拒绝；forceUnlock 显式解锁后恢复。
  const lockFailure = lockGuard(readDocContent(row.content_json), forceUnlock);
  if (lockFailure) return lockFailure;
  const content = readDocContent(version.content_json);
  // 页面树：版本里没有 parentId 时保留当前父页面（恢复正文不应把子页面变成根页面）；
  // Batch 9：同理保留当前同级排序号，避免恢复正文把页面顺序打乱。
  const currentContent = readDocContent(row.content_json);
  const currentParent = sanitizeParentId(currentContent.parentId);
  if (!content.parentId && currentParent) content.parentId = currentParent;
  const currentTreeOrder = sanitizeTreeOrder(currentContent.treeOrder);
  if (content.treeOrder === undefined && currentTreeOrder !== undefined) content.treeOrder = currentTreeOrder;
  if (boolValue(forceUnlock)) clearDocLock(content);
  const title = cleanText(version.title, MAX_TITLE) || row.title;
  const write = withRevisionWrite(db, DOCS_TABLE, docId, expectedOf({ expectedRevision }), () => {
    // 覆盖前先留一份当前状态，恢复错了还能回来。
    insertVersion(db, getDocRow(db, docId)!, "恢复前自动备份");
    persistContent(db, docId, content, { title });
  });
  const updated = getDocRow(db, docId);
  return {
    ok: true,
    item: toDocsItem(updated ?? row),
    content,
    version: toVersionMeta(version),
    revision: write.revision,
  };
}

/** 版本对比某一侧的展示信息。 */
function versionSide(row: VersionRow): DiffSide {
  return {
    kind: "version",
    id: row.id,
    title: row.title,
    ...(row.label ? { label: row.label } : {}),
    createdAt: row.created_at,
  };
}

export interface VersionDiffResult {
  from: DiffSide;
  to: DiffSide;
  blocks: BlockDiff[];
  summary: DocDiffSummary;
}

/**
 * 版本对比（Batch 3）：`versionId` 为基准（from），`against` 为对比目标（to）：
 *   - `against = "current"`（默认）：历史版本 vs 当前正文；
 *   - `against = <versionId>`：任意两个历史版本对比（相同版本返回 400）。
 * 返回结构化块级差异（新增/删除/修改/相同 + modified 的行内文本差异）。
 */
export function compareVersions(
  db: OfficeDb,
  docId: string,
  versionId: string,
  against: unknown = "current",
): ServiceResult<VersionDiffResult> {
  const row = getDocRow(db, docId);
  if (!row) return failNotFound();
  const baseVersion = db.get<VersionRow>(
    "SELECT * FROM office_doc_versions WHERE id = ? AND doc_id = ?",
    versionId,
    docId,
  );
  if (!baseVersion) return serviceFail(404, "版本不存在", "version_not_found");
  const againstId = cleanText(against, 80) || "current";
  if (againstId !== "current" && againstId === versionId) {
    return serviceFail(400, "对比目标不能是同一个版本", "bad_against");
  }
  let targetContent: DocContent;
  let to: DiffSide;
  if (againstId === "current") {
    targetContent = readDocContent(row.content_json);
    to = {
      kind: "current",
      id: docId,
      title: row.title,
      revision: readRevision(row),
      updatedAt: row.updated_at,
    };
  } else {
    const targetVersion = db.get<VersionRow>(
      "SELECT * FROM office_doc_versions WHERE id = ? AND doc_id = ?",
      againstId,
      docId,
    );
    if (!targetVersion) return serviceFail(404, "对比版本不存在", "version_not_found");
    targetContent = readDocContent(targetVersion.content_json);
    to = versionSide(targetVersion);
  }
  const fromContent = readDocContent(baseVersion.content_json);
  const { blocks, summary } = diffDocContents(fromContent, targetContent);
  return { ok: true, from: versionSide(baseVersion), to, blocks, summary };
}

// ----------------------------------------------------------------- page tree

/** 页面树相关查询的文档扫描上限（与列表 API 的 limit 一致）。 */
const PAGE_TREE_SCAN_LIMIT = 500;

/**
 * 校验并规范化父页面 id（Batch 3）：
 *   - 空 / null / "root" → 根页面；
 *   - 不存在 / 在回收站 / 指向自身 / 形成环 / 超过 5 层 → 按根页面处理，返回中文 warning；
 *   - 合法 → 返回父页面 id。
 *
 * 纯校验（不写库）；所有非法输入都不会让写操作失败（「无效则作为根」），
 * 只会把原因写进 warnings，由 HTTP 响应 / Agent 工具转述给用户。
 */
function resolveParentForDoc(db: OfficeDb, docId: string | undefined, raw: unknown): ParentResolution {
  const warnings: string[] = [];
  const isEmpty = raw === undefined || raw === null || (typeof raw === "string" && !raw.trim()) || raw === "root";
  if (isEmpty) return { warnings };
  const parentId = sanitizeParentId(raw);
  if (!parentId) {
    warnings.push("父页面 id 格式无效，已作为根页面");
    return { warnings };
  }
  if (docId && parentId === docId) {
    warnings.push("页面不能把自己的子页面设为自己，已作为根页面");
    return { warnings };
  }
  const target = getDocRow(db, parentId);
  if (!target) {
    warnings.push(`父页面不存在（${parentId}），已作为根页面`);
    return { warnings };
  }
  if (target.trashed === 1) {
    warnings.push("父页面在回收站中，已作为根页面");
    return { warnings };
  }
  const rows = db.all<DocRow>(`SELECT ${SELECT_COLUMNS} FROM ${DOCS_TABLE} WHERE trashed = 0 LIMIT ?`, PAGE_TREE_SCAN_LIMIT);
  const items = rows.map((row) => ({
    id: row.id,
    parentId: sanitizeParentId(readDocContent(row.content_json).parentId),
  }));
  const targetChain = ancestorChainOf(items, parentId);
  if (docId && targetChain.some((entry) => entry.id === docId)) {
    warnings.push("父子关系会形成循环，已作为根页面");
    return { warnings };
  }
  // 目标父页面自身的层级（根页面为 1）；新子页面比它深一层。
  const childDepth = targetChain.length + 2;
  if (childDepth > MAX_PAGE_DEPTH) {
    warnings.push(`页面最多 ${MAX_PAGE_DEPTH} 层，父页面层级过深，已作为根页面`);
    return { warnings };
  }
  if (docId) {
    const height = subtreeHeightOf(items, docId);
    if (childDepth + height - 1 > MAX_PAGE_DEPTH) {
      warnings.push(`页面最多 ${MAX_PAGE_DEPTH} 层，移动后其子页面会超深，已作为根页面`);
      return { warnings };
    }
  }
  return { parentId, warnings };
}

/** 把父页面写进/移出内容 JSON（就地修改）。 */
function applyParentToContent(content: DocContent, parentId: string | undefined): void {
  if (parentId) content.parentId = parentId;
  else delete content.parentId;
}

/** 父页面被移入回收站 / 彻底删除时，把它的直接子页面提升为根页面（不级联删除）。 */
function promoteChildPages(db: OfficeDb, parentId: string): number {
  const rows = db.all<DocRow>(`SELECT ${SELECT_COLUMNS} FROM ${DOCS_TABLE} WHERE id != ?`, parentId);
  let promoted = 0;
  const now = nowIso();
  for (const childRow of rows) {
    const content = readDocContent(childRow.content_json);
    if (sanitizeParentId(content.parentId) !== parentId) continue;
    delete content.parentId;
    db.run(
      `UPDATE ${DOCS_TABLE} SET content_json = ?, revision = revision + 1, updated_at = ? WHERE id = ?`,
      JSON.stringify(content),
      now,
      childRow.id,
    );
    promoted += 1;
  }
  return promoted;
}

/** 页面树扫描条目：原始行 + 解析后的 parentId / treeOrder（Batch 9 排序用）。 */
interface TreeScanEntry {
  row: DocRow;
  parentId?: string;
  treeOrder?: number;
}

const TREE_SCAN_SELECT = `SELECT ${SELECT_COLUMNS} FROM ${DOCS_TABLE} WHERE trashed = 0 ORDER BY updated_at DESC, id DESC LIMIT ?`;

/** 读一次未删除文档的页面树元数据（parentId / treeOrder / revision）。 */
function scanTreeEntries(db: OfficeDb, limit = PAGE_TREE_SCAN_LIMIT): TreeScanEntry[] {
  return db.all<DocRow>(TREE_SCAN_SELECT, limit).map((row) => {
    const content = readDocContent(row.content_json);
    return {
      row,
      parentId: sanitizeParentId(content.parentId),
      treeOrder: sanitizeTreeOrder(content.treeOrder),
    };
  });
}

/** 同父级页面的「追加到末尾」排序号（Batch 9；旧页面没有排序号时也从 1 开始）。 */
function nextOrderForParent(db: OfficeDb, parentId: string | undefined): number {
  const items: SortablePageItem[] = scanTreeEntries(db)
    .filter((entry) => entry.parentId === parentId)
    .map((entry) => ({ id: entry.row.id, parentId: entry.parentId, treeOrder: entry.treeOrder }));
  return nextTreeOrder(items, undefined);
}

/** 同父级页面按 treeOrder 排序（旧页面保持传入顺序 = 更新时间倒序）。 */
function sortedSiblings(entries: TreeScanEntry[], parentId: string | undefined): TreeScanEntry[] {
  const siblings = entries.filter((entry) => entry.parentId === parentId);
  return [...siblings].sort((a, b) =>
    compareTreeSiblings(
      { id: a.row.id, treeOrder: a.treeOrder },
      { id: b.row.id, treeOrder: b.treeOrder },
    ),
  );
}

/** 子页面节点树（Batch 9：depth=2 时再挂一层孙页面，供子页面列表块 / HTML 导出）。 */
export function getDocSubpageNodes(db: OfficeDb, docId: string, depth = 1): DocSubpageNode[] {
  const entries = scanTreeEntries(db);
  const layers = Math.max(1, Math.min(2, Math.trunc(depth) || 1));
  const build = (parentId: string, remaining: number): DocSubpageNode[] => {
    const nodes = sortedSiblings(entries, parentId).map((entry) => {
      const node: DocSubpageNode = toDocsItem(entry.row);
      if (remaining > 1) {
        const children = build(entry.row.id, remaining - 1);
        if (children.length) node.children = children;
      }
      return node;
    });
    return nodes;
  };
  return build(docId, layers);
}

/** 当前文档的直接子页面（未删除，按 treeOrder 升序；depth=2 时附带一层孙页面）。 */
export function listSubpages(
  db: OfficeDb,
  docId: string,
  options: { depth?: number } = {},
): ServiceResult<{ subpages: DocSubpageNode[]; total: number }> {
  const row = getDocRow(db, docId);
  if (!row) return failNotFound();
  const depth = options.depth === 2 ? 2 : 1;
  const subpages = getDocSubpageNodes(db, docId, depth);
  return { ok: true, subpages, total: subpages.length };
}

/** 整棵树：未删除文档按 parentId 递归成森林（无父子关系时就是平铺列表）。 */
export function getDocTree(db: OfficeDb): ServiceResult<{ tree: DocTreeNode[]; total: number }> {
  const items = listDocs(db, { limit: PAGE_TREE_SCAN_LIMIT });
  const toNode = (node: PageTreeNode<DocsItem>): DocTreeNode => ({
    ...node,
    children: node.children.map(toNode),
  });
  // buildDocTree 内部按 treeOrder 排序同父级页面（Batch 9）。
  const tree = buildDocTree(items).map(toNode);
  return { ok: true, tree, total: items.length };
}

// ----------------------------------------------------- 页面树移动 / 排序（Batch 9）

export interface MoveDocTreeInput {
  /** 目标父页面：缺省 = 保持当前父页面；null / "" / "root" = 移到根页面。 */
  parentId?: unknown;
  /** 同级排到参照页面之前 / 之后（与 treeOrder 二选一）。 */
  beforeId?: unknown;
  afterId?: unknown;
  /** 直接指定排序号（有限数字，允许小数；与 beforeId / afterId 二选一）。 */
  treeOrder?: unknown;
  expectedRevision?: unknown;
}

/**
 * 页面树拖拽移动 / 同级排序（Batch 9）：`PATCH /api/office/docs/:id/tree`。
 *
 * 与宽松的 `PATCH /docs/:id {parentId}` 不同，这里对非法移动返回**中文 400**：
 * 目标父页面不存在 / 在回收站、移动到自身内部、移动到自己的子树（防环）、
 * 移动后超过 5 层、排序参照不在目标父级下。成功时：
 *   - 被移动文档写入新的 parentId / treeOrder（revision +1）；
 *   - 同级排序（beforeId / afterId）会在同一事务内把该父级下所有页面重排成
 *     连续整数树序号（兄弟页面的 revision 同步 +1，避免其它窗口用旧快照覆盖排序）。
 */
export function moveDocInTree(
  db: OfficeDb,
  id: string,
  input: MoveDocTreeInput,
): ServiceResult<{ item: DocsItem; revision: number; warnings: string[] }> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();
  if (row.trashed === 1) return serviceFail(400, "文档在回收站中，无法调整页面树", "trashed");
  const hasAnyInput =
    input.parentId !== undefined ||
    input.treeOrder !== undefined ||
    input.beforeId !== undefined ||
    input.afterId !== undefined;
  if (!hasAnyInput) {
    return serviceFail(400, "没有要调整的字段（parentId / treeOrder / beforeId / afterId 至少给一个）", "bad_tree_move");
  }
  const entries = scanTreeEntries(db);
  const current = entries.find((entry) => entry.row.id === id);
  if (!current) return serviceFail(400, "要移动的页面不在当前文档树中", "not_found");

  // 1) 解析目标父页面（严格：不存在 / 回收站直接报错，不回退根页面）。
  let parentId: string | undefined = current.parentId;
  if (input.parentId !== undefined) {
    const raw = input.parentId;
    const isEmpty = raw === null || (typeof raw === "string" && (!raw.trim() || raw.trim() === "root"));
    if (isEmpty) {
      parentId = undefined;
    } else {
      const parsed = sanitizeParentId(raw);
      if (!parsed) return serviceFail(400, "目标父页面 id 无效", "bad_parent");
      const parentRow = getDocRow(db, parsed);
      if (!parentRow) return serviceFail(400, "目标父页面不存在或已被删除", "parent_not_found");
      if (parentRow.trashed === 1) return serviceFail(400, "目标父页面在回收站中，无法移动", "parent_trashed");
      parentId = parsed;
    }
  }

  // 2) 防环 / 深度校验（严格版本，错误信息可直接展示给用户）。
  const checkItems: SortablePageItem[] = entries.map((entry) => ({
    id: entry.row.id,
    parentId: entry.parentId,
    treeOrder: entry.treeOrder,
  }));
  const check = checkPageMove(checkItems, id, parentId);
  if (!check.ok) return serviceFail(400, check.error, check.code);

  // 3) 计算最终排序号：显式 treeOrder > beforeId / afterId 重排 > 追加到末尾。
  let treeOrder: number | undefined;
  let renumbered: Array<{ id: string; treeOrder: number }> = [];
  const beforeId = input.beforeId === undefined ? undefined : sanitizeParentId(input.beforeId);
  const afterId = input.afterId === undefined ? undefined : sanitizeParentId(input.afterId);
  if (input.beforeId !== undefined && !beforeId) return serviceFail(400, "beforeId 无效", "bad_tree_order");
  if (input.afterId !== undefined && !afterId) return serviceFail(400, "afterId 无效", "bad_tree_order");
  if (beforeId && afterId) return serviceFail(400, "beforeId 与 afterId 只能给一个", "bad_tree_order");
  if (input.treeOrder !== undefined) {
    const explicit = sanitizeTreeOrder(input.treeOrder);
    if (explicit === undefined) return serviceFail(400, "treeOrder 无效（需要有限数字）", "bad_tree_order");
    treeOrder = explicit;
  } else if (beforeId || afterId) {
    const refId = beforeId ?? afterId!;
    if (refId === id) return serviceFail(400, "不能以被移动的页面自身作为排序参照", "bad_tree_order");
    const ref = entries.find((entry) => entry.row.id === refId);
    if (!ref) return serviceFail(400, "排序参照页面不存在", "bad_tree_order");
    if (ref.parentId !== parentId) return serviceFail(400, "排序参照页面不在目标父级下", "bad_tree_order");
    const siblings = sortedSiblings(entries, parentId).filter((entry) => entry.row.id !== id);
    const refIndex = siblings.findIndex((entry) => entry.row.id === refId);
    if (refIndex < 0) return serviceFail(400, "排序参照页面不在目标父级下", "bad_tree_order");
    const position = beforeId ? refIndex : refIndex + 1;
    siblings.splice(position, 0, current);
    renumbered = siblings.map((entry, index) => ({ id: entry.row.id, treeOrder: index + 1 }));
    treeOrder = position + 1;
  } else if (parentId !== current.parentId) {
    // 成为另一个父页面的子页面 / 拖到根：追加到该父级最后。
    treeOrder = nextOrderForParent(db, parentId);
  } else if (current.treeOrder !== undefined) {
    treeOrder = current.treeOrder;
  } else {
    treeOrder = nextOrderForParent(db, parentId);
  }

  const warnings: string[] = [];
  // 4) 同一事务内写被移动文档 + 重排其它兄弟页面。
  const write = withRevisionWrite(db, DOCS_TABLE, id, expectedOf(input), () => {
    const content = readDocContent(row.content_json);
    applyParentToContent(content, parentId);
    content.treeOrder = treeOrder!;
    persistContent(db, id, content, { title: row.title });
    for (const entry of renumbered) {
      if (entry.id === id) continue;
      const siblingRow = getDocRow(db, entry.id);
      if (!siblingRow) continue;
      const siblingContent = readDocContent(siblingRow.content_json);
      if (sanitizeTreeOrder(siblingContent.treeOrder) === entry.treeOrder) continue;
      siblingContent.treeOrder = entry.treeOrder;
      // 排序是元信息变化：不改 updated_at（避免「更新时间」被拖动打乱），但 revision +1，
      // 让其它窗口的旧 revision 保存得到 409 而不是把排序覆盖回去。
      db.run(
        `UPDATE ${DOCS_TABLE} SET content_json = ?, revision = revision + 1 WHERE id = ?`,
        JSON.stringify(siblingContent),
        entry.id,
      );
    }
  });
  const updated = getDocRow(db, id)!;
  return {
    ok: true,
    item: toDocsItem(updated),
    revision: write.revision,
    warnings,
  };
}

// ---------------------------------------------------------------------- CRUD

export interface ListDocsOptions {
  docId?:string;
  trashed?: boolean;
  folderId?: string;
  starred?: boolean;
  query?: string;
  sort?: "updated" | "created" | "title";
  limit?: number;
}

export function listDocs(db: OfficeDb, options: ListDocsOptions = {}): DocsItem[] {
  const where: string[] = ["trashed = ?"];
  const params: unknown[] = [options.trashed ? 1 : 0];
  if (options.docId !== undefined) {
    where.push("id = ?");
    params.push(options.docId);
  }
  if (options.folderId) {
    where.push("folder_id = ?");
    params.push(options.folderId);
  }
  if (options.starred) where.push("starred = 1");
  const query = cleanText(options.query, 200);
  if (query) {
    where.push("(title LIKE ? ESCAPE '\\' OR text_content LIKE ? ESCAPE '\\')");
    const like = `%${escapeLike(query)}%`;
    params.push(like, like);
  }
  const order =
    options.sort === "created"
      ? "created_at DESC"
      : options.sort === "title"
        ? "title COLLATE NOCASE ASC"
        : options.trashed
          ? "trashed_at DESC, updated_at DESC"
          : "updated_at DESC";
  const limit = intValue(options.limit, 200, 1, 500);
  const rows = db.all<DocRow>(
    `SELECT ${SELECT_COLUMNS} FROM ${DOCS_TABLE} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`,
    ...params,
    limit,
  );
  // SQL LIKE 已经按标题 + 正文全文匹配（输入里的 % / _ 已转义）。这里不再用
  // 预览文本二次过滤，否则命中正文中部的文档会被错误丢弃。
  return rows.map(toDocsItem);
}

export interface CreateDocInput {
  title?: unknown;
  folderId?: unknown;
  icon?: unknown;
  cover?: unknown;
  blocks?: unknown;
  content?: unknown;
  markdown?: unknown;
  page?: unknown;
  /** 页面设置（Batch 15）：页眉 / 页脚 / 页码；Markdown 创建时也接受。 */
  pageSetup?: unknown;
  /** 父页面 id（Batch 3 页面树）；非法 / 不存在 / 超深时按根页面处理并给 warning。 */
  parentId?: unknown;
}

interface PreparedContent {
  ok: true;
  content: DocContent;
  warnings: string[];
  title: string;
}

// 仅忽略排版空白，保留大小写、数字、标点和拉丁词之间的分隔。
function comparableHeading(value: string): string {
  return value.trim().replace(/\s+/gu, " ").replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu, "");
}

function prepareContent(input: CreateDocInput): PreparedContent | ServiceFail {
  const explicitTitle = cleanText(input.title, MAX_TITLE);
  const markdown = rawText(input.markdown, MAX_MARKDOWN);
  if (markdown.trim()) {
    const split = splitMarkdownTitle(markdown);
    const title = explicitTitle || cleanText(split.title, MAX_TITLE) || DEFAULT_TITLE;
    // 文档名可能只是简称，也可能被截断。仅去掉与实际存储标题重复的首行。
    const duplicate = split.title && comparableHeading(split.title) === comparableHeading(title);
    const source = duplicate ? split.body : markdown;
    const blocks = markdownToBlocks(source);
    if (countRawBlocks(blocks) > MAX_BLOCKS) {
      return serviceFail(400, `文档块数超过上限 ${MAX_BLOCKS}`, "too_many_blocks");
    }
    const content: DocContent = { schema: 1, blocks };
    const page = normalizePage(input.page);
    if (page) content.page = page;
    const pageSetup = normalizePageSetup(input.pageSetup);
    if (pageSetup) content.pageSetup = pageSetup;
    return { ok: true, content, warnings: [], title };
  }
  const rawBlocks = Array.isArray(input.blocks)
    ? input.blocks
    : input.content && typeof input.content === "object"
      ? (input.content as Record<string, unknown>).blocks
      : undefined;
  if (countRawBlocks(rawBlocks) > MAX_BLOCKS) {
    return serviceFail(400, `文档块数超过上限 ${MAX_BLOCKS}`, "too_many_blocks");
  }
  const normalized = normalizeDocContent(input.content ?? { blocks: rawBlocks ?? [] });
  const content = normalized.content;
  if (input.page !== undefined) {
    const page = normalizePage(input.page);
    if (page) content.page = page;
    else delete content.page;
  }
  if (input.pageSetup !== undefined) {
    const pageSetup = normalizePageSetup(input.pageSetup);
    if (pageSetup) content.pageSetup = pageSetup;
    else delete content.pageSetup;
  }
  return { ok: true, content, warnings: normalized.warnings, title: explicitTitle || DEFAULT_TITLE };
}

interface FolderChoice {
  ok: true;
  folderId: string | null;
}

function prepareFolder(db: OfficeDb, raw: unknown): FolderChoice | ServiceFail {
  if (raw === undefined) return { ok: true, folderId: null };
  const folderId = cleanText(raw, 80) || null;
  if (folderId && !folderExists(db, folderId)) return serviceFail(400, "文件夹不存在", "folder_not_found");
  return { ok: true, folderId };
}

export function createDoc(
  db: OfficeDb,
  input: CreateDocInput,
): ServiceResult<{ item: DocsItem; content: DocContent; warnings: string[]; revision: number }> {
  const prepared = prepareContent(input);
  if (!prepared.ok) return prepared;
  const folder = prepareFolder(db, input.folderId);
  if (!folder.ok) return folder;
  const title = prepared.title;
  const icon = cleanText(input.icon, 16) || null;
  const cover = sanitizeCover(input.cover);
  const now = nowIso();
  const id = uid("doc");
  const content = prepared.content;
  // 页面树：显式 parentId 优先；content 里带的 parentId（整篇 content 创建）也接受。
  const previousTreeOrder = sanitizeTreeOrder(content.treeOrder);
  const parent = resolveParentForDoc(
    db,
    undefined,
    input.parentId !== undefined ? input.parentId : content.parentId,
  );
  applyParentToContent(content, parent.parentId);
  // Batch 9：新建子页面追加到父级末尾（旧父页面没有排序号时也从 1 开始）；
  // 显式 content.treeOrder 优先（导入 / 复制场景）。
  if (parent.parentId && previousTreeOrder === undefined) {
    content.treeOrder = nextOrderForParent(db, parent.parentId);
  }
  const warnings = [...prepared.warnings, ...parent.warnings];
  const text = extractText(content);
  db.run(
    `INSERT INTO ${DOCS_TABLE} (id, title, folder_id, icon, cover, starred, trashed, trashed_at, content_json, text_content, word_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, 0, NULL, ?, ?, ?, ?, ?)`,
    id,
    title,
    folder.folderId,
    icon,
    cover,
    JSON.stringify(content),
    text,
    countWords(text),
    now,
    now,
  );
  const row = getDocRow(db, id)!;
  return {
    ok: true,
    item: toDocsItem(row),
    content,
    warnings,
    revision: readRevision(row),
  };
}

export interface UpdateDocInput {
  title?: unknown;
  icon?: unknown;
  cover?: unknown;
  starred?: unknown;
  folderId?: unknown;
  content?: unknown;
  blocks?: unknown;
  markdown?: unknown;
  page?: unknown;
  /** 页面设置（Batch 15）：对象形式为局部补丁（headerText / footerText / showPageNumbers /
   * startPage），`pageSetup:null` 清除；首次写入时自动带入旧 page.header/footer。 */
  pageSetup?: unknown;
  recordVersion?: unknown;
  trashed?: unknown;
  expectedRevision?: unknown;
  /** 父页面 id（Batch 3）：传 null / "" 移回根页面；非法值按根页面处理并给 warning。 */
  parentId?: unknown;
  /** 同父级排序号（Batch 9）：有限数字；与 parentId 同时给时按新父级排序。 */
  treeOrder?: unknown;
  /** 文档锁定（Batch 4）：`{locked:true|false}` 走元信息通道，锁定时也允许。 */
  locked?: unknown;
  /** 图标尺寸 / 位置偏好（Batch 4，仅影响编辑器标题区展示）。 */
  iconSize?: unknown;
  iconPosition?: unknown;
  /** 显式解锁后写入（Batch 4）：内容写操作在锁定时可用它强制继续。 */
  forceUnlock?: unknown;
}

export function updateDoc(
  db: OfficeDb,
  id: string,
  input: UpdateDocInput,
): ServiceResult<{
  item: DocsItem;
  content: DocContent;
  versioned: boolean;
  warnings: string[];
  revision: number;
}> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();

  const pageChanged = input.page !== undefined;
  const pageSetupChanged = input.pageSetup !== undefined;
  const parentChanged = input.parentId !== undefined;
  /** Batch 9：同级排序号更新（与 parentId 一起走内容写通道）。 */
  const treeOrderChanged = input.treeOrder !== undefined;
  const metaChanged =
    input.locked !== undefined || input.iconSize !== undefined || input.iconPosition !== undefined;
  const contentWrite =
    input.content !== undefined ||
    input.blocks !== undefined ||
    input.markdown !== undefined ||
    pageChanged ||
    pageSetupChanged ||
    parentChanged ||
    treeOrderChanged;
  const currentContent = readDocContent(row.content_json);
  // 锁定只读态：正文写被拒绝（403 locked）；标题/图标/封面/收藏/锁定本身等元信息仍可改。
  if (contentWrite && isDocLocked(currentContent) && !boolValue(input.forceUnlock)) return lockedFail();
  const contentChanged = contentWrite || metaChanged;
  let nextContent: DocContent | undefined;
  let warnings: string[] = [];
  if (contentChanged) {
    const markdown = rawText(input.markdown, MAX_MARKDOWN);
    if (markdown.trim()) {
      const blocks = markdownToBlocks(markdown);
      if (countRawBlocks(blocks) > MAX_BLOCKS) {
        return serviceFail(400, `文档块数超过上限 ${MAX_BLOCKS}`, "too_many_blocks");
      }
      nextContent = { schema: 1, blocks };
    } else {
      const rawBlocks = Array.isArray(input.blocks)
        ? input.blocks
        : input.content && typeof input.content === "object"
          ? (input.content as Record<string, unknown>).blocks
          : undefined;
      if (input.content !== undefined || input.blocks !== undefined) {
        if (countRawBlocks(rawBlocks) > MAX_BLOCKS) {
          return serviceFail(400, `文档块数超过上限 ${MAX_BLOCKS}`, "too_many_blocks");
        }
        const normalized = normalizeDocContent(input.content ?? { blocks: rawBlocks ?? [] });
        nextContent = normalized.content;
        warnings = normalized.warnings;
      }
    }
    // 页面设置单独传 `page` 时，在现有内容上覆盖（原样保留块）。
    // Batch 2：对象形式的局部 page（如只传 header/footer）与现有页面设置合并，
    // 不会把未提供的 size/orientation/margin 重置成默认值；`page:null` 仍然清除。
    if (pageChanged) {
      const baseContent = nextContent ?? readDocContent(row.content_json);
      const rawPage = input.page;
      if (rawPage && typeof rawPage === "object" && !Array.isArray(rawPage)) {
        const patch = rawPage as Record<string, unknown>;
        const normalized = normalizePage(rawPage)!;
        const merged: DocPage = { ...resolveDocPage(baseContent.page) };
        if ("size" in patch) merged.size = normalized.size;
        if ("orientation" in patch) merged.orientation = normalized.orientation;
        if ("margin" in patch) merged.margin = normalized.margin;
        if ("header" in patch) {
          if (normalized.header) merged.header = normalized.header;
          else delete merged.header;
        }
        if ("footer" in patch) {
          if (normalized.footer) merged.footer = normalized.footer;
          else delete merged.footer;
        }
        baseContent.page = merged;
      } else {
        const page = normalizePage(rawPage);
        if (page) baseContent.page = page;
        else delete baseContent.page;
      }
      nextContent = baseContent;
    }
    // 页面设置（Batch 15）：对象形式是局部补丁，只覆盖传入字段；`pageSetup:null`
    // 清除整份页面设置。首次写入时把旧 page.header/footer 带入，避免只改一个字段
    // 就把旧文档的页眉页脚一起丢掉（旧字段回退见 model.effectivePageSetup）。
    if (pageSetupChanged) {
      const baseContent = nextContent ?? readDocContent(row.content_json);
      const rawSetup = input.pageSetup;
      if (rawSetup && typeof rawSetup === "object" && !Array.isArray(rawSetup)) {
        const patch = rawSetup as Record<string, unknown>;
        const seeded: DocPageSetup = { ...(baseContent.pageSetup ?? {}) };
        if (!baseContent.pageSetup) {
          const legacy = effectivePageSetup(baseContent);
          if (legacy.headerText) seeded.headerText = legacy.headerText;
          if (legacy.footerText) seeded.footerText = legacy.footerText;
        }
        const normalized = normalizePageSetup(rawSetup);
        if ("headerText" in patch) {
          if (normalized?.headerText) seeded.headerText = normalized.headerText;
          else delete seeded.headerText;
        }
        if ("footerText" in patch) {
          if (normalized?.footerText) seeded.footerText = normalized.footerText;
          else delete seeded.footerText;
        }
        if ("showPageNumbers" in patch) {
          if (typeof patch.showPageNumbers === "boolean") seeded.showPageNumbers = patch.showPageNumbers;
          else delete seeded.showPageNumbers;
        }
        if ("startPage" in patch) {
          const startPage = sanitizeStartPage(patch.startPage);
          if (startPage !== undefined) seeded.startPage = startPage;
          else delete seeded.startPage;
        }
        const mergedSetup = normalizePageSetup(seeded);
        if (mergedSetup) baseContent.pageSetup = mergedSetup;
        else delete baseContent.pageSetup;
      } else {
        delete baseContent.pageSetup;
      }
      nextContent = baseContent;
    }
    // 页面树（Batch 3）：显式 parentId 优先；整篇 content 里带的 parentId 次之；
    // 都没有时继承旧父页面（Markdown / blocks 整篇替换不应把子页面变成根页面）。
    const previousParent = sanitizeParentId(readDocContent(row.content_json).parentId);
    const baseContent = nextContent ?? readDocContent(row.content_json);
    const candidateParent =
      input.parentId !== undefined
        ? input.parentId
        : baseContent.parentId !== undefined
          ? baseContent.parentId
          : previousParent;
    if (candidateParent !== previousParent || input.parentId !== undefined) {
      const parent = resolveParentForDoc(db, id, candidateParent);
      applyParentToContent(baseContent, parent.parentId);
      warnings = [...warnings, ...parent.warnings];
    } else if (previousParent && baseContent.parentId === undefined) {
      // 整篇替换（markdown / blocks）生成的新内容对象没有 parentId：继承当前父页面。
      baseContent.parentId = previousParent;
    } else if (!previousParent) {
      delete baseContent.parentId;
    }
    // Batch 9：同级排序号（treeOrder）：
    //   1. 显式传 treeOrder → 按传入值规范化（非法值给 warning、保留旧值）；
    //   2. parentId 真的变了 → 追加到新父级最后，保证移动后出现在列表末尾；
    //   3. 整篇替换没带 treeOrder → 继承旧排序号；新建的内容对象也不丢排序。
    const previousTreeOrder = sanitizeTreeOrder(currentContent.treeOrder);
    if (treeOrderChanged) {
      const nextOrder = sanitizeTreeOrder(input.treeOrder);
      if (nextOrder === undefined) warnings.push("treeOrder 无效（需要有限数字），已忽略");
      else baseContent.treeOrder = nextOrder;
    } else if (parentChanged && (baseContent.parentId ?? undefined) !== previousParent) {
      const sentinel: SortablePageItem[] = scanTreeEntries(db)
        .filter((entry) => entry.parentId === sanitizeParentId(baseContent.parentId) && entry.row.id !== id)
        .map((entry) => ({ id: entry.row.id, treeOrder: entry.treeOrder }));
      baseContent.treeOrder = nextTreeOrder(sentinel, undefined);
    } else if (baseContent.treeOrder === undefined && previousTreeOrder !== undefined) {
      baseContent.treeOrder = previousTreeOrder;
    }
    // Batch 4：显式 forceUnlock 时清除锁定；locked / iconSize / iconPosition 走元信息补丁
    // （不论正文是否同时写入，都在同一份内容快照里落库）。
    if (boolValue(input.forceUnlock)) clearDocLock(baseContent);
    if (metaChanged) {
      if (input.locked !== undefined) applyLockMeta(baseContent, input.locked);
      applyIconMeta(baseContent, input.iconSize, input.iconPosition);
    }
    nextContent = baseContent;
    if (!nextContent) return serviceFail(400, "content 或 blocks 参数无效", "bad_content");
  }

  let title = row.title;
  if (input.title !== undefined) title = cleanText(input.title, MAX_TITLE) || DEFAULT_TITLE;
  let folderId = row.folder_id;
  if (input.folderId !== undefined) {
    const folder = prepareFolder(db, input.folderId);
    if (!folder.ok) return folder;
    folderId = folder.folderId;
  }
  const icon = input.icon === undefined ? row.icon : cleanText(input.icon, 16) || null;
  const cover = input.cover === undefined ? row.cover : sanitizeCover(input.cover);
  const starredInput = optionalBool(input.starred);
  const starred = starredInput === undefined ? row.starred : starredInput ? 1 : 0;
  const trashedInput = optionalBool(input.trashed);
  const trashed = trashedInput === undefined ? row.trashed : trashedInput ? 1 : 0;
  const recordVersion = boolValue(input.recordVersion);

  const result = withRevisionWrite(db, DOCS_TABLE, id, expectedOf(input), () => {
    db.run(
      `UPDATE ${DOCS_TABLE} SET title = ?, folder_id = ?, icon = ?, cover = ?, starred = ?, trashed = ?, trashed_at = ?, updated_at = ? WHERE id = ?`,
      title,
      folderId,
      icon,
      cover,
      starred,
      trashed,
      trashed ? (row.trashed_at ?? nowIso()) : null,
      nowIso(),
      id,
    );
    let versioned = false;
    if (nextContent) {
      persistContent(db, id, nextContent, { title });
      const snapshotRow = getDocRow(db, id)!;
      versioned = autoVersionIfNeeded(db, snapshotRow, recordVersion).versioned;
    }
    return { versioned };
  });

  const updated = getDocRow(db, id)!;
  return {
    ok: true,
    item: toDocsItem(updated),
    content: readDocContent(updated.content_json),
    versioned: result.result.versioned,
    warnings,
    revision: result.revision,
  };
}

export function trashDoc(
  db: OfficeDb,
  id: string,
  expectedRevision?: unknown,
): ServiceResult<{ item: DocsItem; revision: number; promotedChildren: number }> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();
  const now = nowIso();
  const write = withRevisionWrite(db, DOCS_TABLE, id, expectedOf({ expectedRevision }), () => {
    db.run(`UPDATE ${DOCS_TABLE} SET trashed = 1, trashed_at = ?, updated_at = ? WHERE id = ?`, now, now, id);
    // 页面树：父页面进回收站时，直接子页面提升为根页面（不级联删除）。
    return promoteChildPages(db, id);
  });
  return {
    ok: true,
    item: toDocsItem(getDocRow(db, id)!),
    revision: write.revision,
    promotedChildren: write.result,
  };
}

export function restoreDoc(
  db: OfficeDb,
  id: string,
  expectedRevision?: unknown,
): ServiceResult<{ item: DocsItem; revision: number }> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();
  if (row.trashed !== 1) return serviceFail(400, "文档不在回收站", "not_trashed");
  const write = withRevisionWrite(db, DOCS_TABLE, id, expectedOf({ expectedRevision }), () => {
    db.run(`UPDATE ${DOCS_TABLE} SET trashed = 0, trashed_at = NULL, updated_at = ? WHERE id = ?`, nowIso(), id);
  });
  return { ok: true, item: toDocsItem(getDocRow(db, id)!), revision: write.revision };
}

/**
 * 彻底删除：先按 expectedRevision 校验（过期返回 409，内容不动），再在同一事务里
 * 删除正文/评论/版本。文档行本身已不存在，因此没有可返回的新 revision。
 */
export function deleteDoc(
  db: OfficeDb,
  id: string,
  expectedRevision?: unknown,
): ServiceResult<{ deleted: true; title: string; promotedChildren: number }> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();
  let promotedChildren = 0;
  db.transaction(() => {
    assertExpectedRevision(db, DOCS_TABLE, id, expectedOf({ expectedRevision }));
    // 页面树：彻底删除父页面时子页面提升为根页面（不级联删除）。
    promotedChildren = promoteChildPages(db, id);
    db.run("DELETE FROM office_doc_versions WHERE doc_id = ?", id);
    db.run("DELETE FROM office_doc_comments WHERE doc_id = ?", id);
    db.run(`DELETE FROM ${DOCS_TABLE} WHERE id = ?`, id);
  });
  return { ok: true, deleted: true, title: row.title, promotedChildren };
}

export function duplicateDoc(
  db: OfficeDb,
  id: string,
  titleInput?: unknown,
  expectedRevision?: unknown,
): ServiceResult<{ item: DocsItem; revision: number }> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();
  const content = readDocContent(row.content_json);
  const copyContent: DocContent = {
    schema: 1,
    blocks: content.blocks.map(cloneBlockTree),
    // Round 4 / Batch 15：复制文档保留页面设置与页眉页脚 / 页码。
    ...(content.page ? { page: { ...content.page } } : {}),
    ...(content.pageSetup ? { pageSetup: { ...content.pageSetup } } : {}),
  };
  const title = cleanText(titleInput, MAX_TITLE) || cleanText(`${row.title} 副本`, MAX_TITLE) || DEFAULT_TITLE;
  const now = nowIso();
  const newId = uid("doc");
  const text = extractText(copyContent);
  const write = withRevisionWrite(db, DOCS_TABLE, id, expectedOf({ expectedRevision }), () => {
    db.run(
      `INSERT INTO ${DOCS_TABLE} (id, title, folder_id, icon, cover, starred, trashed, trashed_at, content_json, text_content, word_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, NULL, ?, ?, ?, ?, ?)`,
      newId,
      title,
      row.folder_id,
      row.icon,
      row.cover,
      JSON.stringify(copyContent),
      text,
      countWords(text),
      now,
      now,
    );
    return newId;
  });
  return { ok: true, item: toDocsItem(getDocRow(db, write.result)!), revision: write.revision };
}

// ------------------------------------------------------------------- content

export function getDoc(db: OfficeDb, id: string): ServiceResult<{ item: DocsItem; content: DocContent }> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();
  const content = readDocContent(row.content_json);
  const item: DocsItem = {
    ...toDocsItem(row),
    blockCount: blockCount(content),
    versionCount: db.count("office_doc_versions", "doc_id = ?", id),
    commentCount: db.count("office_doc_comments", "doc_id = ?", id),
    resolvedCommentCount: db.count("office_doc_comments", "doc_id = ? AND resolved = 1", id),
  };
  return { ok: true, item, content };
}

function saveContent(
  db: OfficeDb,
  row: DocRow,
  content: DocContent,
  options: { recordVersion?: boolean; expectedRevision?: unknown } = {},
): { item: DocsItem; content: DocContent; versioned: boolean; revision: number } {
  const write = withRevisionWrite(db, DOCS_TABLE, row.id, expectedOf(options), () => {
    persistContent(db, row.id, content);
    const snapshotRow = getDocRow(db, row.id)!;
    return autoVersionIfNeeded(db, snapshotRow, boolValue(options.recordVersion)).versioned;
  });
  const updated = getDocRow(db, row.id)!;
  return {
    item: toDocsItem(updated),
    content: readDocContent(updated.content_json),
    versioned: write.result,
    revision: write.revision,
  };
}

export interface BlocksInput {
  blocks?: unknown;
  markdown?: unknown;
  after?: unknown;
  index?: unknown;
  recordVersion?: unknown;
  expectedRevision?: unknown;
  /** Batch 4：锁定文档显式解锁后写入。 */
  forceUnlock?: unknown;
}

function blocksFromInput(input: BlocksInput): { ok: true; blocks: DocBlock[] } | ServiceFail {
  const markdown = rawText(input.markdown, MAX_MARKDOWN);
  if (markdown.trim()) {
    const blocks = markdownToBlocks(markdown);
    if (!blocks.length) return serviceFail(400, "Markdown 内容为空或无法识别", "empty_blocks");
    if (countRawBlocks(blocks) > MAX_BLOCKS) return serviceFail(400, `块数量超过上限 ${MAX_BLOCKS}`, "too_many_blocks");
    return { ok: true, blocks };
  }
  const raw = Array.isArray(input.blocks) ? input.blocks : [];
  if (!raw.length) return serviceFail(400, "blocks 必须是非空数组", "empty_blocks");
  if (countRawBlocks(raw) > MAX_BLOCKS) return serviceFail(400, `块数量超过上限 ${MAX_BLOCKS}`, "too_many_blocks");
  const normalized = normalizeDocContent({ blocks: raw });
  if (!normalized.content.blocks.length) return serviceFail(400, "blocks 里没有有效内容", "empty_blocks");
  return { ok: true, blocks: normalized.content.blocks };
}

export function insertDocBlocks(
  db: OfficeDb,
  id: string,
  input: BlocksInput,
): ServiceResult<{
  item: DocsItem;
  content: DocContent;
  inserted: string[];
  parentId?: string;
  versioned: boolean;
  revision: number;
}> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();
  const prepared = blocksFromInput(input);
  if (!prepared.ok) return prepared;
  const content = readDocContent(row.content_json);
  const lockFailure = lockGuard(content, input.forceUnlock);
  if (lockFailure) return lockFailure;
  const incoming = prepared.blocks.reduce((sum, block) => sum + countBlockTree(block), 0);
  if (blockCount(content) + incoming > MAX_BLOCKS) {
    return serviceFail(400, `文档块数超过上限 ${MAX_BLOCKS}`, "too_many_blocks");
  }
  const afterId = cleanText(input.after, 80) || undefined;
  const index = input.index === undefined ? undefined : intValue(input.index, content.blocks.length, 0, content.blocks.length);
  const inserted = insertBlockList(content.blocks, prepared.blocks, { afterId, index });
  if (!inserted.ok) return serviceFail(400, inserted.error, "bad_block_position");
  const saved = saveContent(db, row, content, {
    recordVersion: boolValue(input.recordVersion),
    expectedRevision: input.expectedRevision,
  });
  return {
    ok: true,
    item: saved.item,
    content: saved.content,
    inserted: prepared.blocks.map((block) => block.id),
    ...(inserted.parentId ? { parentId: inserted.parentId } : {}),
    versioned: saved.versioned,
    revision: saved.revision,
  };
}

function mergeBlock(existing: DocBlock, patch: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing };
  mergeInto(merged, patch, 0);
  return merged;
}

function mergeInto(target: Record<string, unknown>, source: Record<string, unknown>, depth: number): void {
  if (depth > 4) return;
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      target[key] = value;
      continue;
    }
    if (value && typeof value === "object") {
      const current = target[key];
      const base =
        current && typeof current === "object" && !Array.isArray(current)
          ? { ...(current as Record<string, unknown>) }
          : {};
      target[key] = base;
      mergeInto(base, value as Record<string, unknown>, depth + 1);
      continue;
    }
    target[key] = value;
  }
}

export function updateDocBlock(
  db: OfficeDb,
  id: string,
  blockId: string,
  input: {
    patch?: unknown;
    block?: unknown;
    recordVersion?: unknown;
    expectedRevision?: unknown;
    forceUnlock?: unknown;
  },
): ServiceResult<{ item: DocsItem; content: DocContent; block: DocBlock; versioned: boolean; revision: number }> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();
  const cleanBlockId = cleanText(blockId, 80);
  if (!cleanBlockId) return serviceFail(400, "块参数无效", "bad_block");
  const content = readDocContent(row.content_json);
  const lockFailure = lockGuard(content, input.forceUnlock);
  if (lockFailure) return lockFailure;
  const location = findBlock(content.blocks, cleanBlockId);
  if (!location) return serviceFail(404, "块不存在", "block_not_found");

  let rawNext: unknown;
  if (input.block !== undefined && input.block !== null) {
    if (typeof input.block !== "object" || Array.isArray(input.block)) {
      return serviceFail(400, "block 参数无效", "bad_block");
    }
    rawNext = { ...(input.block as Record<string, unknown>), id: cleanBlockId };
  } else if (input.patch !== undefined && input.patch !== null) {
    if (typeof input.patch !== "object" || Array.isArray(input.patch)) {
      return serviceFail(400, "patch 参数无效", "bad_block");
    }
    rawNext = mergeBlock(location.block, input.patch as Record<string, unknown>);
    (rawNext as Record<string, unknown>).id = cleanBlockId;
  } else {
    return serviceFail(400, "缺少 patch 或 block 参数", "bad_block");
  }

  const normalized = normalizeDocContent({ blocks: [rawNext] });
  const next = normalized.content.blocks[0];
  if (!next) return serviceFail(400, "块参数无效（缺少必要字段）", "bad_block");
  replaceBlockInTree(content.blocks, cleanBlockId, next);
  const saved = saveContent(db, row, content, {
    recordVersion: boolValue(input.recordVersion),
    expectedRevision: input.expectedRevision,
  });
  const savedBlock = findBlock(saved.content.blocks, cleanBlockId)?.block;
  return {
    ok: true,
    item: saved.item,
    content: saved.content,
    block: savedBlock ?? next,
    versioned: saved.versioned,
    revision: saved.revision,
  };
}

export function deleteDocBlock(
  db: OfficeDb,
  id: string,
  blockId: string,
  options: { recordVersion?: unknown; expectedRevision?: unknown; forceUnlock?: unknown } = {},
): ServiceResult<{ item: DocsItem; content: DocContent; deleted: DocBlock; versioned: boolean; revision: number }> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();
  const cleanBlockId = cleanText(blockId, 80);
  if (!cleanBlockId) return serviceFail(400, "块参数无效", "bad_block");
  const content = readDocContent(row.content_json);
  const lockFailure = lockGuard(content, options.forceUnlock);
  if (lockFailure) return lockFailure;
  const removed = removeBlock(content.blocks, cleanBlockId);
  if (!removed) return serviceFail(404, "块不存在", "block_not_found");
  const saved = saveContent(db, row, content, {
    recordVersion: boolValue(options.recordVersion),
    expectedRevision: options.expectedRevision,
  });
  return {
    ok: true,
    item: saved.item,
    content: saved.content,
    deleted: removed.removed,
    versioned: saved.versioned,
    revision: saved.revision,
  };
}

export function moveDocBlock(
  db: OfficeDb,
  id: string,
  blockId: string,
  input: {
    after?: unknown;
    parent?: unknown;
    recordVersion?: unknown;
    expectedRevision?: unknown;
    forceUnlock?: unknown;
  },
): ServiceResult<{ item: DocsItem; content: DocContent; moved: string; versioned: boolean; revision: number }> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();
  const cleanBlockId = cleanText(blockId, 80);
  if (!cleanBlockId) return serviceFail(400, "块参数无效", "bad_block");
  const afterId = cleanText(input.after, 80) || undefined;
  const parentId = cleanText(input.parent, 80) || undefined;
  if (!afterId && !parentId) return serviceFail(400, "需要 after 或 parent 指定移动位置", "bad_block_position");
  const content = readDocContent(row.content_json);
  const lockFailure = lockGuard(content, input.forceUnlock);
  if (lockFailure) return lockFailure;
  if (!findBlock(content.blocks, cleanBlockId)) return serviceFail(404, "块不存在", "block_not_found");
  const moved = moveBlockInTree(content.blocks, cleanBlockId, { afterId, parentId });
  if (!moved.ok) return serviceFail(400, moved.error, "bad_block_position");
  const saved = saveContent(db, row, content, {
    recordVersion: boolValue(input.recordVersion),
    expectedRevision: input.expectedRevision,
  });
  return {
    ok: true,
    item: saved.item,
    content: saved.content,
    moved: cleanBlockId,
    versioned: saved.versioned,
    revision: saved.revision,
  };
}

export function duplicateDocBlock(
  db: OfficeDb,
  id: string,
  blockId: string,
  options: { recordVersion?: unknown; expectedRevision?: unknown; forceUnlock?: unknown } = {},
): ServiceResult<{ item: DocsItem; content: DocContent; block: DocBlock; versioned: boolean; revision: number }> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();
  const cleanBlockId = cleanText(blockId, 80);
  if (!cleanBlockId) return serviceFail(400, "块参数无效", "bad_block");
  const content = readDocContent(row.content_json);
  const lockFailure = lockGuard(content, options.forceUnlock);
  if (lockFailure) return lockFailure;
  const location = findBlock(content.blocks, cleanBlockId);
  if (!location) return serviceFail(404, "块不存在", "block_not_found");
  if (blockCount(content) + countBlockTree(location.block) > MAX_BLOCKS) {
    return serviceFail(400, `文档块数超过上限 ${MAX_BLOCKS}`, "too_many_blocks");
  }
  const copy = cloneBlockTree(location.block);
  location.siblings.splice(location.index + 1, 0, copy);
  const saved = saveContent(db, row, content, {
    recordVersion: boolValue(options.recordVersion),
    expectedRevision: options.expectedRevision,
  });
  return {
    ok: true,
    item: saved.item,
    content: saved.content,
    block: copy,
    versioned: saved.versioned,
    revision: saved.revision,
  };
}

// -------------------------------------------------------------- replace text

export function replaceDocText(
  db: OfficeDb,
  id: string,
  input: {
    find?: unknown;
    replace?: unknown;
    all?: unknown;
    recordVersion?: unknown;
    expectedRevision?: unknown;
    forceUnlock?: unknown;
  },
): ServiceResult<{ item: DocsItem; content: DocContent; replaced: number; versioned: boolean; revision: number }> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();
  const content = readDocContent(row.content_json);
  const lockFailure = lockGuard(content, input.forceUnlock);
  if (lockFailure) return lockFailure;
  const find = rawText(input.find, 500);
  if (!find.trim()) return serviceFail(400, "查找内容不能为空", "bad_find");
  const replacement = rawText(input.replace, 5_000);
  const replaceAll = input.all !== false;
  const matcher = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  let replaced = 0;
  let stopped = false;
  const replaceString = (value: string): string => {
    if (!value || stopped) return value;
    return value.replace(matcher, () => {
      if (!replaceAll && replaced > 0) {
        stopped = true;
        return find;
      }
      replaced += 1;
      return replacement;
    });
  };

  walkBlocks(content.blocks, (block) => {
    if (stopped) return;
    if (block.spans?.length) {
      block.spans = normalizeSpans(
        block.spans.map((span) => {
          const next = replaceString(span.text);
          return next === span.text ? span : { ...span, text: next };
        }),
      );
    }
    if (typeof block.text === "string") block.text = replaceString(block.text);
    if (typeof block.alt === "string") block.alt = replaceString(block.alt);
    if (typeof block.name === "string") block.name = replaceString(block.name);
    if (typeof block.title === "string") block.title = replaceString(block.title);
    if (typeof block.description === "string") block.description = replaceString(block.description);
    if (block.rows?.length) block.rows = block.rows.map((cells) => cells.map((cell) => replaceString(cell)));
  });
  if (replaced === 0) {
    const revision = assertExpectedRevision(db, DOCS_TABLE, id, expectedOf(input));
    return { ok: true, item: toDocsItem(getDocRow(db, id) ?? row), content, replaced: 0, versioned: false, revision };
  }
  const saved = saveContent(db, row, content, {
    recordVersion: boolValue(input.recordVersion),
    expectedRevision: input.expectedRevision,
  });
  return {
    ok: true,
    item: saved.item,
    content: saved.content,
    replaced,
    versioned: saved.versioned,
    revision: saved.revision,
  };
}

// -------------------------------------------------------------------- search

export function searchDocs(db: OfficeDb, query: string, limit = 20): OfficeSearchHit[] {
  const clean = cleanText(query, 200);
  if (!clean) return [];
  const like = `%${escapeLike(clean)}%`;
  const rows = db.all<DocRow>(
    `SELECT ${SELECT_COLUMNS} FROM ${DOCS_TABLE} WHERE trashed = 0 AND (title LIKE ? ESCAPE '\\' OR text_content LIKE ? ESCAPE '\\') ORDER BY updated_at DESC LIMIT ?`,
    like,
    like,
    intValue(limit, 20, 1, 100),
  );
  return rows
    .filter((row) => textMatches(row.title, clean) || textMatches(row.text_content, clean))
    .map((row) => {
      const item = toDocsItem(row);
      return { ...item, snippet: snippetFor(`${row.title} ${row.text_content}`, clean) };
    });
}

export function docsStats(db: OfficeDb): OfficeAppStats {
  return {
    total: db.count(DOCS_TABLE, "trashed = 0"),
    starred: db.count(DOCS_TABLE, "trashed = 0 AND starred = 1"),
    trashed: db.count(DOCS_TABLE, "trashed = 1"),
    recent: listDocs(db, { limit: 6 }),
  };
}

export function getDocStats(
  db: OfficeDb,
  id: string,
): ServiceResult<{ stats: DocStats; comments: number; resolvedComments: number; versions: number }> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();
  const content = readDocContent(row.content_json);
  return {
    ok: true,
    stats: docStats(content, row.text_content),
    comments: db.count("office_doc_comments", "doc_id = ?", id),
    resolvedComments: db.count("office_doc_comments", "doc_id = ? AND resolved = 1", id),
    versions: db.count("office_doc_versions", "doc_id = ?", id),
  };
}

// ------------------------------------------------------------------ comments

interface CommentRow {
  id: string;
  doc_id: string;
  parent_id: string | null;
  block_id: string | null;
  anchor_text: string | null;
  /** 图片区域锚点 JSON（Batch 6）；旧评论为 NULL。 */
  anchor_json: string | null;
  /** 图片附件 JSON（Batch 8）：`[{url,mime,size,name}]`；旧评论为 NULL。 */
  attachments_json: string | null;
  author: string;
  body: string;
  resolved: number;
  created_at: string;
  updated_at: string;
}

function toComment(row: CommentRow): DocComment {
  const anchor = parseImageCommentAnchor(row.anchor_json);
  const attachments = parseCommentAttachments(row.attachments_json);
  // Batch 14：读取时把 Markdown 正文解析成片段（纯函数，无副作用；旧纯文本评论是单个 text 片段）。
  const rich = parseCommentRichText(row.body);
  return {
    id: row.id,
    docId: row.doc_id,
    ...(row.parent_id ? { parentId: row.parent_id } : {}),
    ...(row.block_id ? { blockId: row.block_id } : {}),
    ...(row.anchor_text ? { anchorText: row.anchor_text } : {}),
    ...(anchor ? { anchor } : {}),
    ...(attachments ? { attachments } : {}),
    author: row.author,
    body: row.body,
    segments: rich.segments,
    resolved: row.resolved === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getCommentRow(db: OfficeDb, docId: string, commentId: string): CommentRow | undefined {
  return db.get<CommentRow>("SELECT * FROM office_doc_comments WHERE id = ? AND doc_id = ?", commentId, docId);
}

/**
 * 列出评论线程：只返回根评论，每个根评论带 `replies[]`（按时间升序）。
 *
 * `resolved` 过滤作用于根评论（解决状态属于整个线程）；回复不单独解决。
 * 旧版平铺调用方仍可通过 `comments[i].id/body/resolved` 工作（回复只是多了子数组）。
 */
export function listComments(
  db: OfficeDb,
  docId: string,
  options: { resolved?: boolean } = {},
): ServiceResult<{ comments: DocCommentThread[]; total: number; unresolvedRoots: number; replies: number }> {
  const row = getDocRow(db, docId);
  if (!row) return failNotFound();
  ensureCommentThreadSchema(db);
  const rows = db.all<CommentRow>(
    "SELECT * FROM office_doc_comments WHERE doc_id = ? ORDER BY created_at ASC, id ASC",
    docId,
  );
  const roots = new Map<string, DocCommentThread>();
  const repliesByParent = new Map<string, DocComment[]>();
  for (const commentRow of rows) {
    if (commentRow.parent_id) {
      const list = repliesByParent.get(commentRow.parent_id) ?? [];
      list.push(toComment(commentRow));
      repliesByParent.set(commentRow.parent_id, list);
    }
  }
  for (const commentRow of rows) {
    if (commentRow.parent_id) continue;
    const thread: DocCommentThread = { ...toComment(commentRow), replies: repliesByParent.get(commentRow.id) ?? [] };
    if (options.resolved !== undefined && thread.resolved !== options.resolved) continue;
    roots.set(commentRow.id, thread);
  }
  const comments = [...roots.values()];
  const replyTotal = comments.reduce((sum, thread) => sum + thread.replies.length, 0);
  return {
    ok: true,
    comments,
    total: rows.length,
    unresolvedRoots: comments.filter((thread) => !thread.resolved).length,
    replies: replyTotal,
  };
}

// ------------------------------------------------- 评论图片附件（Batch 8）

/** 附件规范化只需要读取用户 files 目录（有 store 时按磁盘真实文件校验）。 */
type AttachmentStore = Pick<Store, "defaultFilesDir">;

function attachmentFail(index: number, error: string): ServiceFail {
  return serviceFail(400, `第 ${index + 1} 个图片附件${error}`, "bad_comment_attachment");
}

function attachmentSizeLabel(): string {
  return `${Math.round(MAX_COMMENT_ATTACHMENT_SIZE / 1024 / 1024)}MB`;
}

/**
 * 规范化评论图片附件（数量 / 大小 / MIME / URL）：
 *   - 入参必须是数组且 ≤{@link MAX_COMMENT_ATTACHMENTS} 个，否则 400；
 *   - 元素既可以是 `{url, mime, size, name}` 对象，也可以是纯 URL 字符串（Agent 工具）；
 *   - URL 只接受 `/api/office/files/<name>.<ext>` 本地图片地址，或 `data:image/…;base64,…`
 *     （有 store 时先解码落盘复用图片上传校验，再规范化成本地 URL）；
 *   - 有 store 时按磁盘真实文件读取 MIME / 大小 / 存在性，避免只信任客户端声明；
 *   - 单个 >5MB、非 png/jpeg/webp/gif、非法 URL 都返回 400 `bad_comment_attachment`。
 *
 * 无 store（直接调用服务层 / 单元测试）时退化为按声明字段校验。
 */
export function normalizeCommentAttachments(
  store: AttachmentStore | undefined,
  raw: unknown,
): ServiceResult<{ attachments: CommentAttachment[] }> {
  if (raw === undefined || raw === null) return { ok: true, attachments: [] };
  if (!Array.isArray(raw)) return serviceFail(400, "attachments 必须是图片附件数组", "bad_comment_attachment");
  if (raw.length > MAX_COMMENT_ATTACHMENTS) {
    return serviceFail(
      400,
      `单条评论最多 ${MAX_COMMENT_ATTACHMENTS} 个图片附件（当前 ${raw.length} 个）`,
      "bad_comment_attachment",
    );
  }
  const attachments: CommentAttachment[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    const record = item && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : undefined;
    const urlInput = typeof item === "string" ? item : record?.url;
    const dataInfo = parseCommentAttachmentDataUrl(urlInput);
    if (dataInfo) {
      if (!store) {
        return attachmentFail(index, "是 data URL，但当前调用没有文件存储，无法落盘；请先上传图片再传本地 URL");
      }
      if (dataInfo.size > MAX_COMMENT_ATTACHMENT_SIZE) return attachmentFail(index, `超过 ${attachmentSizeLabel()} 上限`);
      const saved = saveImageUpload(store, { dataUrl: dataInfo.dataUrl, name: record?.name });
      if (!saved.ok) return attachmentFail(index, `保存失败：${saved.error}`);
      if (saved.size > MAX_COMMENT_ATTACHMENT_SIZE) return attachmentFail(index, `超过 ${attachmentSizeLabel()} 上限`);
      const normalized = sanitizeCommentAttachment({ url: saved.url, mime: saved.mime, size: saved.size, name: record?.name });
      if (!normalized) return attachmentFail(index, "规范化失败（只支持 png / jpeg / webp / gif）");
      attachments.push(normalized);
      continue;
    }
    const url = sanitizeCommentAttachmentUrl(urlInput);
    if (!url) {
      return attachmentFail(index, "的 url 必须是 /api/office/files/… 本地图片地址或图片 data URL");
    }
    if (store) {
      const name = uploadNameFromUrl(url);
      if (!name) return attachmentFail(index, "的 url 不是本应用上传地址");
      const read = readImageUpload(store, name);
      if (!read.ok) return attachmentFail(index, `读取失败：${read.error}`);
      if (!(COMMENT_ATTACHMENT_MIMES as readonly string[]).includes(read.mime)) {
        return attachmentFail(index, `类型 ${read.mime} 不受支持（仅 png / jpeg / webp / gif）`);
      }
      if (read.size > MAX_COMMENT_ATTACHMENT_SIZE) return attachmentFail(index, `超过 ${attachmentSizeLabel()} 上限`);
      const normalized = sanitizeCommentAttachment({
        url,
        mime: read.mime,
        size: read.size,
        name: record?.name ?? sanitizeAttachmentName(read.name),
      });
      if (!normalized) return attachmentFail(index, "规范化失败（MIME 与扩展名不一致或大小非法）");
      attachments.push(normalized);
      continue;
    }
    const declaredMime = typeof record?.mime === "string" ? record.mime : commentAttachmentMimeFromUrl(url);
    const declaredSize = Number(record?.size);
    if (Number.isFinite(declaredSize) && declaredSize > MAX_COMMENT_ATTACHMENT_SIZE) {
      return attachmentFail(index, `超过 ${attachmentSizeLabel()} 上限`);
    }
    const normalized = sanitizeCommentAttachment({
      url,
      mime: declaredMime,
      size: record?.size,
      name: record?.name,
    });
    if (!normalized) {
      return attachmentFail(
        index,
        `格式无效：需要 png/jpeg/webp/gif 的 MIME 与 1–${attachmentSizeLabel()} 的 size（url 用本地上传地址）`,
      );
    }
    attachments.push(normalized);
  }
  return { ok: true, attachments };
}

/**
 * 评论正文规范化（Batch 14）：受限 Markdown 富文本 + @提及 token。
 *
 * - 原始输入 > {@link MAX_COMMENT_RAW} 直接 400（中文错误；可见正文上限 {@link MAX_COMMENT}，
 *   Markdown 标记 / 链接 URL 允许一定冗余，但不能无限大）；
 * - 合法提及 token 重新序列化、非法 token 降级纯文本；格式标记解析 / 转义 / 按可见长度截断；
 * - 有降级构造（未闭合标记 / 非法链接 / 非法提及）时返回中文 `warnings`（HTTP 201 与 Agent 工具共用）。
 */
function prepareCommentRichBody(raw: unknown): ServiceResult<{ body: string; warnings: string[] }> {
  const rawLength = typeof raw === "string" ? raw.replace(/\u0000/g, "").length : 0;
  if (rawLength > MAX_COMMENT_RAW) {
    return serviceFail(
      400,
      `评论正文过长（最多 ${MAX_COMMENT} 字；Markdown 格式标记与链接也计入预算，当前 ${rawLength} 字符）`,
      "bad_comment",
    );
  }
  const rich = parseCommentRichText(rawText(raw, MAX_COMMENT_RAW));
  if (!rich.text) return serviceFail(400, "评论内容不能为空", "bad_comment");
  const warnings: string[] = [];
  if (rich.invalid > 0) {
    warnings.push(
      `有 ${rich.invalid} 处评论格式未生效（未闭合标记 / 非法链接 / 非法提及），已按纯文本显示`,
    );
  }
  return { ok: true, body: rich.text, warnings };
}

export function addComment(
  db: OfficeDb,
  docId: string,
  input: {
    body?: unknown;
    blockId?: unknown;
    anchorText?: unknown;
    /** 图片区域锚点（Batch 6）：`{blockId, rect:{x,y,w,h}}`；与 blockId 二选一或一致。 */
    anchor?: unknown;
    /** 图片附件（Batch 8）：≤4 个 `{url, mime, size, name}` 或纯 URL 字符串。 */
    attachments?: unknown;
    author?: unknown;
    parentId?: unknown;
    expectedRevision?: unknown;
  },
  /** 评论图片附件需要落盘 / 校验真实文件时传入用户 store（HTTP 与 Agent 工具都带）。 */
  store?: AttachmentStore,
): ServiceResult<{ comment: DocComment; threadId: string; revision: number; warnings: string[] }> {
  const row = getDocRow(db, docId);
  if (!row) return failNotFound();
  ensureCommentThreadSchema(db);
  // Batch 14：评论正文升级为受限 Markdown 富文本（加粗 / 斜体 / 删除线 / 行内代码 / 链接 /
  // 换行 + @提及 token）。合法提及 token 重新序列化、非法 token 降级纯文本、正文按可见长度截断；
  // 存储仍是 Markdown 原文（旧纯文本评论照常解析）。
  const richBody = prepareCommentRichBody(input.body);
  if (!richBody.ok) return richBody;
  const body = richBody.body;
  // Batch 8：图片附件（创建与回复都支持；PATCH 不改附件）。
  const attachmentsResult = normalizeCommentAttachments(store, input.attachments);
  if (!attachmentsResult.ok) return attachmentsResult;
  const attachments = attachmentsResult.attachments;
  // 回复：先定位父评论（父评论不存在 404 优先），并记录可继承的根评论字段。
  const parentId = cleanText(input.parentId, 80) || undefined;
  let inheritedBlockId: string | undefined;
  let inheritedAnchorText: string | undefined;
  let inheritedAnchor: ImageCommentAnchor | undefined;
  if (parentId) {
    const parent = getCommentRow(db, docId, parentId);
    if (!parent) return serviceFail(404, "父评论不存在", "comment_not_found");
    if (parent.parent_id) return serviceFail(400, "只支持回复根评论，不支持多级回复", "bad_comment");
    inheritedBlockId = parent.block_id ?? undefined;
    inheritedAnchorText = parent.anchor_text ?? undefined;
    // 线程级锚点：回复自动继承根评论的图片区域（与 anchorText 的继承规则一致）。
    inheritedAnchor = parseImageCommentAnchor(parent.anchor_json);
  }
  // 图片区域锚点（Batch 6）：blockId 必须是当前文档存在的 image 块。
  // 「块不存在 / 不是图片块」直接拒绝（而不是降级成普通块评论），前端框选永远
  // 由真实图片块产生；读取历史评论时只做格式解析，不因块被删除而丢弃数据。
  const rawAnchor = input.anchor === undefined || input.anchor === null ? undefined : input.anchor;
  const anchorInput = rawAnchor === undefined ? undefined : sanitizeImageCommentAnchor(rawAnchor);
  if (rawAnchor !== undefined && !anchorInput) {
    return serviceFail(400, "图片区域无效：需要 blockId 与 0–1 的 rect {x,y,w,h}", "bad_comment_anchor");
  }
  if (anchorInput && parentId) {
    return serviceFail(400, "回复不能单独指定图片区域，请回复根评论", "bad_comment_anchor");
  }
  const explicitBlockId = cleanText(input.blockId, 80) || undefined;
  if (anchorInput && explicitBlockId && explicitBlockId !== anchorInput.blockId) {
    return serviceFail(400, "blockId 与图片区域的 blockId 不一致", "bad_comment_anchor");
  }
  const blockId = anchorInput?.blockId ?? explicitBlockId ?? inheritedBlockId;
  if (blockId) {
    const content = readDocContent(row.content_json);
    const location = findBlock(content.blocks, blockId);
    if (!location) return serviceFail(400, "评论关联的块不存在", "block_not_found");
    if (anchorInput && location.block.type !== "image") {
      return serviceFail(400, "图片区域评论只能标注图片块", "block_not_image");
    }
  }
  // 回复继承根评论锚点；显式指定了不同 blockId 时不继承（避免 blockId 与区域错位）。
  const inheritedForThread =
    inheritedAnchor && (!explicitBlockId || explicitBlockId === inheritedAnchor.blockId) ? inheritedAnchor : undefined;
  const anchor = anchorInput ?? inheritedForThread;
  const author = cleanText(input.author, 60) || "我";
  const anchorText = rawText(input.anchorText, 500).trim() || inheritedAnchorText;
  const now = nowIso();
  const id = uid("dcmt");
  const write = withRevisionWrite(db, DOCS_TABLE, docId, expectedOf(input), () => {
    db.run(
      "INSERT INTO office_doc_comments (id, doc_id, parent_id, block_id, anchor_text, anchor_json, attachments_json, author, body, resolved, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
      id,
      docId,
      parentId ?? null,
      blockId ?? null,
      anchorText ?? null,
      anchor ? JSON.stringify(anchor) : null,
      attachments.length ? JSON.stringify(attachments) : null,
      author,
      body,
      now,
      now,
    );
    return id;
  });
  const created = db.get<CommentRow>("SELECT * FROM office_doc_comments WHERE id = ?", write.result)!;
  return {
    ok: true,
    comment: toComment(created),
    threadId: parentId ?? id,
    revision: write.revision,
    warnings: richBody.warnings,
  };
}

export function updateComment(
  db: OfficeDb,
  docId: string,
  commentId: string,
  input: { body?: unknown; resolved?: unknown; expectedRevision?: unknown },
): ServiceResult<{ comment: DocComment; revision: number; warnings: string[] }> {
  const docRow = getDocRow(db, docId);
  if (!docRow) return failNotFound();
  ensureCommentThreadSchema(db);
  const existing = getCommentRow(db, docId, commentId);
  if (!existing) return serviceFail(404, "评论不存在", "comment_not_found");
  // 解决状态属于线程：只能由根评论承载；回复支持改正文/删除。
  if (existing.parent_id && input.resolved !== undefined) {
    return serviceFail(400, "回复不支持单独标记解决，请解决根评论", "bad_comment");
  }
  // Batch 14：改正文同样走评论富文本规范化（非法 token / 未闭合标记降级纯文本、按可见长度截断）。
  const richBody = input.body === undefined ? undefined : prepareCommentRichBody(input.body);
  if (richBody && !richBody.ok) return richBody;
  const body = richBody ? richBody.body : existing.body;
  if (!body) return serviceFail(400, "评论内容不能为空", "bad_comment");
  const resolvedInput = optionalBool(input.resolved);
  const resolved = resolvedInput === undefined ? existing.resolved : resolvedInput ? 1 : 0;
  const write = withRevisionWrite(db, DOCS_TABLE, docId, expectedOf(input), () => {
    db.run(
      "UPDATE office_doc_comments SET body = ?, resolved = ?, updated_at = ? WHERE id = ? AND doc_id = ?",
      body,
      resolved,
      nowIso(),
      commentId,
      docId,
    );
  });
  const updated = db.get<CommentRow>("SELECT * FROM office_doc_comments WHERE id = ?", commentId)!;
  return { ok: true, comment: toComment(updated), revision: write.revision, warnings: richBody?.warnings ?? [] };
}

/** 删除评论：删除根评论时级联删除其全部回复；删除回复只影响自己。 */
export function deleteComment(
  db: OfficeDb,
  docId: string,
  commentId: string,
  expectedRevision?: unknown,
): ServiceResult<{ deleted: true; repliesDeleted: number; wasRoot: boolean; revision: number }> {
  const docRow = getDocRow(db, docId);
  if (!docRow) return failNotFound();
  ensureCommentThreadSchema(db);
  const existing = getCommentRow(db, docId, commentId);
  if (!existing) return serviceFail(404, "评论不存在", "comment_not_found");
  const wasRoot = !existing.parent_id;
  const write = withRevisionWrite(db, DOCS_TABLE, docId, expectedOf({ expectedRevision }), () => {
    let repliesDeleted = 0;
    if (wasRoot) {
      repliesDeleted = db.count("office_doc_comments", "doc_id = ? AND parent_id = ?", docId, commentId);
      db.run("DELETE FROM office_doc_comments WHERE doc_id = ? AND parent_id = ?", docId, commentId);
    }
    db.run("DELETE FROM office_doc_comments WHERE id = ? AND doc_id = ?", commentId, docId);
    return repliesDeleted;
  });
  return { ok: true, deleted: true, repliesDeleted: write.result, wasRoot, revision: write.revision };
}

// -------------------------------------------------------------------- import

export function importDoc(
  db: OfficeDb,
  input: { title?: unknown; markdown?: unknown; folderId?: unknown; icon?: unknown },
): ServiceResult<{ item: DocsItem; content: DocContent; warnings: string[]; revision: number }> {
  const markdown = rawText(input.markdown, MAX_MARKDOWN);
  if (!markdown.trim()) return serviceFail(400, "markdown 内容不能为空", "bad_markdown");
  return createDoc(db, { title: input.title, folderId: input.folderId, icon: input.icon, markdown });
}

export interface ImportDocxInput {
  dataBase64?: unknown;
  path?: unknown;
  title?: unknown;
  folderId?: unknown;
  parentId?: unknown;
}

/**
 * 导入 Word（.docx，Batch 3）：`dataBase64` 或用户工作区 `path` 二选一，
 * 解析正文为块模型后创建在线文档。`title` 为空时依次回退：
 * docProps/core.xml 标题 → path 模式的文件名 →「未命名文档」。
 */
export function importDocx(
  db: OfficeDb,
  store: Pick<Store, "defaultFilesDir">,
  input: ImportDocxInput,
): ServiceResult<{ item: DocsItem; warnings: string[]; revision: number }> {
  const read = readDocxInput(store, input);
  if (!read.ok) return serviceFail(read.status, read.error, read.code);
  let parsed: ParsedDocx;
  try {
    parsed = parseDocx(read.buffer);
  } catch (error) {
    if (error instanceof DocxImportError) {
      return serviceFail(error.code === "too_large" ? 413 : 400, error.message, error.code);
    }
    throw error;
  }
  const title =
    cleanText(input.title, MAX_TITLE) ||
    cleanText(parsed.title, MAX_TITLE) ||
    cleanText(read.fallbackTitle, MAX_TITLE) ||
    DEFAULT_TITLE;
  const created = createDoc(db, {
    title,
    blocks: parsed.content.blocks,
    folderId: input.folderId,
    parentId: input.parentId,
  });
  if (!created.ok) return created;
  return {
    ok: true,
    item: created.item,
    warnings: [...parsed.warnings, ...created.warnings],
    revision: created.revision,
  };
}

/** 导出用的只读视图：内容 + 行（路由与工具共用）。 */
export function exportView(db: OfficeDb, id: string): ServiceResult<{ row: DocRow; content: DocContent }> {
  const row = getDocRow(db, id);
  if (!row) return failNotFound();
  return { ok: true, row, content: readDocContent(row.content_json) };
}

/** 内容纯文本摘要（工具返回详情时用）。 */
export function contentDigest(content: DocContent, max = 4_000): string {
  return summarizeContent(content, max);
}
