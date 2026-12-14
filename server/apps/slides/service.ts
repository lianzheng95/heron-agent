/**
 * 在线演示——服务层（数据库读写、事务、文本索引）。
 *
 * 每个写操作都在一个 SQLite 事务里完成「读取 → 修改 JSON → 回写内容 + 文本索引 +
 * updated_at」，因此列表/搜索永远不会读到一半的状态。服务层不依赖 Express，
 * HTTP 路由与 Agent 工具都直接调用这里的函数，错误通过 `SlidesError` 携带
 * 中文可操作信息与 HTTP 状态码统一抛出。
 */
import { nowIso, uid } from "../../clock.js";
import type { Store } from "../../store.js";
import { folderExists } from "../folders.js";
import {
  cleanText,
  cleanOptionalText,
  intValue,
  objectBody,
  optionalBool,
  parseJson,
  rawText,
  stringifyJson,
  textMatches,
} from "../util.js";
import type { OfficeItemSummary, OfficeAppStats } from "../types.js";
import type { OfficeDb } from "../db.js";
import {
  assertExpectedRevision,
  bumpRevision,
  readRevision,
  withRevisionWrite,
} from "../revision.js";
import {
  CUSTOM_LAYOUT_STYLE_KEYS,
  DEFAULT_LAYOUT_PLACEHOLDERS,
  DEFAULT_THEME,
  LAYOUT_STYLE_KEYS,
  MAX_ANIMATION_ORDER,
  MAX_COMMENT_ATTACHMENTS,
  MAX_COMMENT_ATTACHMENT_SIZE,
  MAX_COMMENT_AUTHOR,
  MAX_COMMENT_BODY,
  MAX_COMMENTS_PER_DECK,
  MAX_CUSTOM_LAYOUTS,
  MAX_CUSTOM_LAYOUT_NAME,
  MAX_ELEMENTS_PER_SLIDE,
  MAX_FOOTER_TEXT,
  MAX_GROUP_DEPTH,
  MAX_LINKED_ELEMENTS_PER_SLIDE,
  MAX_LINKS_PER_DECK,
  MAX_LINK_URL,
  MAX_NOTES,
  MAX_PLACEHOLDER_H,
  MAX_PLACEHOLDER_W,
  MAX_PLACEHOLDER_X,
  MAX_PLACEHOLDER_Y,
  MAX_SLIDES,
  MAX_TABLE_COLS,
  MAX_TABLE_ROWS,
  MIN_PLACEHOLDER_H,
  MIN_PLACEHOLDER_W,
  PLACEHOLDER_ROLES,
  SLIDE_LAYOUTS,
  animationSummary,
  applyPlaceholderInheritance,
  cleanColor,
  cloneDeck,
  cloneSlide,
  commentAttachmentMimeFromUrl,
  createCustomLayoutKey,
  customLayoutsError,
  deckText,
  deckTitleFromContent,
  elementLinkError,
  elementsBoundingBox,
  groupDepthOf,
  isBuiltinLayoutId,
  isCustomLayoutId,
  layoutBaseOf,
  linkSummary,
  nextAnimationOrder,
  normalizeBackground,
  normalizeCustomLayoutKey,
  normalizeCustomLayouts,
  normalizeDeck,
  normalizeElement,
  normalizeElementList,
  normalizeLayouts,
  normalizeSections,
  normalizeSize,
  normalizeTheme,
  parseCommentAttachmentDataUrl,
  parseCommentAttachments,
  reconcileSections,
  replaceDeckText,
  resolveLayoutStyle,
  sanitizeAttachmentName,
  sanitizeCommentAttachment,
  sanitizeCommentAttachmentUrl,
  sectionsError,
  slideLayoutStyle,
  tableColumnCount,
  tableMergesError,
  transformElement,
  validateAnimation,
  validateSize,
  COMMENT_ATTACHMENT_MIMES,
  type CommentAttachment,
  type CustomLayoutId,
  type DeckContent,
  type DeckCustomLayout,
  type DeckLayouts,
  type DeckSize,
  type DeckTheme,
  type ElementAnimation,
  type ElementLink,
  type GroupElement,
  type LayoutBodyStyle,
  type LayoutPlaceholderTextStyle,
  type LayoutTitleStyle,
  type PlaceholderRole,
  type Slide,
  type SlideElement,
  type SlideLayout,
  type SlideLayoutId,
  type SlideLayoutStyle,
} from "./model.js";
import {
  BUILTIN_THEMES,
  LAYOUT_LABELS,
  createSlide,
  customLayoutFromBase,
  customLayoutSummary,
  findTheme,
  inheritLayoutStyle,
  layoutLabelOf,
  layoutStyleSummary,
  nextElementBox,
  resolveLayout,
  resolveTransition,
  switchLayoutPlaceholders,
  type SlideSpec,
} from "./layouts.js";
import { SLIDE_TEMPLATES, findTemplate } from "./templates.js";
import { PptxImportError, decodePptxBase64, parsePptx, type PptxImportStats } from "./import.js";
// Batch 13：评论图片附件复用共享的上传落盘 / 读取校验（docs 应用注册的通用端点）。
import { readImageUpload, saveImageUpload, uploadNameFromUrl } from "../docs/uploads.js";

/** 可预期的业务错误：`status` 给 HTTP 层，`code` 给前端/Agent 判断。 */
export class SlidesError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status = 400, code = "bad_request") {
    super(message);
    this.name = "SlidesError";
    this.status = status;
    this.code = code;
  }
}

interface DeckRow {
  id: string;
  title: string;
  folder_id: string | null;
  icon: string | null;
  starred: number;
  trashed: number;
  trashed_at: string | null;
  content_json: string;
  text_content: string;
  /** 乐观并发版本：每次写入 +1；旧档（v2 迁移前）为 1。 */
  revision: number;
  created_at: string;
  updated_at: string;
}

const ROW_COLUMNS =
  "id, title, folder_id, icon, starred, trashed, trashed_at, content_json, text_content, revision, created_at, updated_at";

const DEFAULT_ICON = "🖼️";
const LIST_LIMIT = 300;

function rowDeck(row: DeckRow): DeckContent {
  return normalizeDeck(parseJson<unknown>(row.content_json, undefined));
}

function rowSummary(row: DeckRow): OfficeItemSummary {
  const raw = parseJson<{ theme?: { name?: unknown }; slides?: Array<{ hidden?: unknown }>; size?: unknown }>(
    row.content_json,
    {},
  );
  const slides = Array.isArray(raw?.slides) ? raw.slides : [];
  const slideCount = slides.length;
  // Batch 11：隐藏页数量（放映 / 打印 / HTML 导出会跳过）。
  const hiddenCount = slides.filter((slide) => slide && typeof slide === "object" && slide.hidden === true).length;
  const themeName = typeof raw?.theme?.name === "string" ? raw.theme.name : "";
  const size = normalizeSize(raw?.size);
  return {
    id: row.id,
    app: "slides",
    title: row.title,
    icon: row.icon ?? DEFAULT_ICON,
    starred: row.starred === 1,
    ...(row.folder_id ? { folderId: row.folder_id } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: readRevision(row),
    ...(row.text_content ? { preview: row.text_content.replace(/\s+/g, " ").slice(0, 120) } : {}),
    meta: {
      slides: slideCount,
      hidden: hiddenCount,
      ...(themeName ? { theme: themeName } : {}),
      width: size.width,
      height: size.height,
    },
  };
}

function requireRow(db: OfficeDb, id: string): DeckRow {
  const row = db.get<DeckRow>(`SELECT ${ROW_COLUMNS} FROM office_slides WHERE id = ?`, id);
  if (!row) throw new SlidesError("演示文稿不存在", 404, "not_found");
  return row;
}

function requireSlide(deck: DeckContent, slideId: string): { slide: Slide; index: number } {
  const index = deck.slides.findIndex((slide) => slide.id === slideId);
  if (index < 0) throw new SlidesError("幻灯片不存在", 404, "not_found");
  return { slide: deck.slides[index], index };
}

function requireElement(deck: DeckContent, slideId: string, elementId: string): SlideElement {
  const { slide } = requireSlide(deck, slideId);
  const element = slide.elements.find((item) => item.id === elementId);
  if (!element) throw new SlidesError("元素不存在", 404, "not_found");
  return element;
}

function assertFolder(db: OfficeDb, folderId: string | undefined | null): string | null {
  if (!folderId) return null;
  if (!folderExists(db, folderId)) throw new SlidesError("文件夹不存在", 400, "bad_folder");
  return folderId;
}

function resolveThemeInput(input: unknown, fallback: DeckTheme = DEFAULT_THEME): DeckTheme {
  if (typeof input === "string") {
    const name = cleanText(input, 40);
    const theme = BUILTIN_THEMES.find((item) => item.name === name);
    if (!theme) {
      throw new SlidesError(
        `主题「${name}」不存在，可选主题：${BUILTIN_THEMES.map((item) => item.name).join(" / ")}`,
        400,
        "bad_theme",
      );
    }
    return { ...theme };
  }
  if (input && typeof input === "object") return normalizeTheme(input, fallback);
  return { ...fallback };
}

interface PersistOptions {
  title?: string;
  folderId?: string | null;
  icon?: string | null;
  starred?: boolean;
}

/** 只写内容列（revision 由 `commitDeck` 在同一事务内校验并递增）。 */
function persistDeck(db: OfficeDb, row: DeckRow, deck: DeckContent, options: PersistOptions = {}): DeckRow {
  const now = nowIso();
  const title = options.title ?? row.title;
  const folderId = options.folderId === undefined ? row.folder_id : options.folderId;
  const icon = options.icon === undefined ? row.icon : options.icon;
  const starred = options.starred === undefined ? row.starred : options.starred ? 1 : 0;
  db.run(
    "UPDATE office_slides SET title = ?, folder_id = ?, icon = ?, starred = ?, content_json = ?, text_content = ?, updated_at = ? WHERE id = ?",
    title,
    folderId,
    icon,
    starred,
    stringifyJson(deck),
    deckText(deck),
    now,
    row.id,
  );
  return { ...row, title, folder_id: folderId, icon, starred, content_json: stringifyJson(deck), text_content: deckText(deck), updated_at: now };
}

/**
 * 演示写入的统一提交入口：在一个 SQLite 事务里
 *   1. 若客户端给了 `expectedRevision`，与库中 revision 比对，过期抛 409；
 *   2. 写内容（含标题/文件夹/收藏等元信息）；
 *   3. `revision = revision + 1`。
 * 返回带新 revision 的 row 与新 revision，供 HTTP / Agent 工具回给客户端链式写入。
 */
function commitDeck(
  db: OfficeDb,
  row: DeckRow,
  deck: DeckContent,
  expected: number | undefined,
  options: PersistOptions = {},
  /** 与内容写入同一事务内执行的级联清理（评论等独立表，不影响 revision）。 */
  afterWrite?: () => void,
): { row: DeckRow; revision: number } {
  const { result, revision } = withRevisionWrite(db, "office_slides", row.id, expected, () => {
    const persisted = persistDeck(db, row, deck, options);
    afterWrite?.();
    return persisted;
  });
  return { row: { ...result, revision }, revision };
}

function insertDeck(
  db: OfficeDb,
  input: { title: string; folderId: string | null; icon: string; deck: DeckContent; starred?: boolean },
): DeckRow {
  const now = nowIso();
  const row: DeckRow = {
    id: uid("sld"),
    title: input.title,
    folder_id: input.folderId,
    icon: input.icon,
    starred: input.starred ? 1 : 0,
    trashed: 0,
    trashed_at: null,
    content_json: stringifyJson(input.deck),
    text_content: deckText(input.deck),
    revision: 1,
    created_at: now,
    updated_at: now,
  };
  db.run(
    "INSERT INTO office_slides (id, title, folder_id, icon, starred, trashed, trashed_at, content_json, text_content, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?, 1, ?, ?)",
    row.id,
    row.title,
    row.folder_id,
    row.icon,
    row.starred,
    row.content_json,
    row.text_content,
    row.created_at,
    row.updated_at,
  );
  return row;
}

function normalizeSlideSpecs(value: unknown): SlideSpec[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_SLIDES).map((item) => objectBody(item) as SlideSpec);
}

function deckSlidesFromSpecs(specs: SlideSpec[], theme: DeckTheme, size: DeckSize, layouts: DeckLayouts = {}): Slide[] {
  const slides = specs.map((spec, index) => {
    const layout = resolveLayout(spec.layout);
    return createSlide(spec, theme, index, size, layouts[layout]);
  });
  return slides.slice(0, MAX_SLIDES);
}

// ------------------------------------------------------------------ 列表/详情

export interface ListDecksOptions {
  trashed?: boolean;
  folderId?: string;
  starred?: boolean;
  query?: string;
  limit?: number;
}

export function listDecks(db: OfficeDb, options: ListDecksOptions = {}): OfficeItemSummary[] {
  const limit = intValue(options.limit, LIST_LIMIT, 1, LIST_LIMIT);
  const needle = cleanText(options.query, 200);
  let rows = db.all<DeckRow>(
    `SELECT ${ROW_COLUMNS} FROM office_slides WHERE trashed = ? ORDER BY starred DESC, updated_at DESC LIMIT ?`,
    options.trashed ? 1 : 0,
    limit,
  );
  if (needle) {
    rows = rows.filter((row) => textMatches(row.title, needle) || textMatches(row.text_content, needle));
  }
  let items = rows.map(rowSummary);
  if (options.folderId) items = items.filter((item) => item.folderId === options.folderId);
  if (options.starred) items = items.filter((item) => item.starred);
  return items;
}

export interface DeckDetail {
  item: OfficeItemSummary;
  deck: DeckContent;
}

export function getDeckDetail(db: OfficeDb, id: string): DeckDetail {
  const row = requireRow(db, id);
  return { item: rowSummary(row), deck: rowDeck(row) };
}

// ------------------------------------------------------------------ 新建/复制

export interface CreateDeckInput {
  title?: unknown;
  folderId?: unknown;
  icon?: unknown;
  theme?: unknown;
  template?: unknown;
  slides?: unknown;
  starred?: unknown;
  /** 画布尺寸，缺省 960×540；支持 {width,height} 或 "16:9" / "4:3" / "16:10"。 */
  size?: unknown;
  /** 母版 / 布局默认样式（可选，按版式 id）。 */
  layouts?: unknown;
}

export interface DeckMutation {
  item: OfficeItemSummary;
  deck: DeckContent;
  /** 本次写入后的新 revision（写入方可用它链式发起下一次写入）。 */
  revision: number;
}

export function createDeck(db: OfficeDb, input: CreateDeckInput): DeckMutation & { id: string } {
  const template = input.template === undefined || input.template === null || input.template === "" ? undefined : findTemplate(input.template);
  if (input.template !== undefined && input.template !== null && input.template !== "" && !template) {
    throw new SlidesError(`模板不存在：${cleanText(input.template, 40)}`, 400, "bad_template");
  }
  const folderId = assertFolder(db, cleanOptionalText(input.folderId, 80));
  let theme: DeckTheme;
  try {
    theme = resolveThemeInput(input.theme, template ? findTheme(template.theme) : DEFAULT_THEME);
  } catch (error) {
    if (input.theme === undefined && template) theme = findTheme(template.theme);
    else throw error;
  }
  const title =
    cleanText(input.title, 200) ||
    template?.name ||
    "";
  // 显式传入尺寸时严格校验（非法给中文错误）；缺省用 960×540。
  let size = normalizeSize(undefined);
  if (input.size !== undefined) {
    const requested = validateSize(input.size);
    if (!requested) {
      throw new SlidesError("画布尺寸无效：宽 480–1920、高 360–1200，宽高比需在 0.8–2.4 之间", 400, "bad_size");
    }
    size = requested;
  }
  const specs = normalizeSlideSpecs(input.slides);
  const layouts = normalizeLayouts(input.layouts);
  const slideSpecs = specs.length ? specs : (template?.slides ?? [{ layout: "title", title }]);
  let slides = deckSlidesFromSpecs(slideSpecs, theme, size, layouts);
  if (!slides.length) slides = [createSlide({ layout: "title", title: title || "未命名演示" }, theme, 0, size)];
  const deck = normalizeDeck({ theme, size, layouts, slides });
  const finalTitle = cleanText(title, 200) || deckTitleFromContent(deck) || "未命名演示";
  const icon = cleanText(input.icon, 8) || DEFAULT_ICON;
  return db.transaction(() => {
    const row = insertDeck(db, {
      title: finalTitle,
      folderId,
      icon,
      deck,
      starred: input.starred === true,
    });
    return { id: row.id, item: rowSummary(row), deck, revision: row.revision };
  });
}

/**
 * 复制整份演示。副本从 revision 1 开始；可选的 `expectedRevision` 用于确认
 * 「复制的确实是当时看到的那一版」——源文档本身不写入、不递增 revision。
 */
export function duplicateDeck(db: OfficeDb, id: string, expected?: number): DeckMutation & { id: string } {
  const row = requireRow(db, id);
  const deck = cloneDeck(rowDeck(row));
  const title = `${row.title} 副本`.slice(0, 200);
  return db.transaction(() => {
    assertExpectedRevision(db, "office_slides", row.id, expected);
    const copy = insertDeck(db, {
      title,
      folderId: row.folder_id,
      icon: row.icon ?? DEFAULT_ICON,
      deck,
    });
    return { id: copy.id, item: rowSummary(copy), deck, revision: copy.revision };
  });
}

// ------------------------------------------------------------------ PPTX 导入

export interface ImportPptxInput {
  /** PPTX 文件的 base64（可带 data URL 前缀），HTTP JSON 契约与 Agent 工具使用。 */
  pptxBase64?: unknown;
  /** 二进制直传（HTTP `application/octet-stream`，前端大文件避开全局 JSON 体积上限）。 */
  pptxBuffer?: Buffer;
  title?: unknown;
  folderId?: unknown;
}

export interface ImportPptxResult {
  id: string;
  item: OfficeItemSummary;
  deck: DeckContent;
  warnings: string[];
  bytes: number;
  /** Batch 7：导入统计（slides / transitions / animations / sections）。 */
  stats: PptxImportStats;
  /** 新建演示从 revision 1 开始（导入不覆盖任何已有内容）。 */
  revision: number;
}

function asImportError(error: unknown): SlidesError {
  if (error instanceof SlidesError) return error;
  if (error instanceof PptxImportError) return new SlidesError(error.message, 400, error.code);
  return new SlidesError(`PPTX 导入失败：${error instanceof Error ? error.message : String(error)}`, 500, "import_failed");
}

/**
 * 把 PPTX 导入为一份新的在线演示。
 *
 * 顺序很关键：先校验文件夹 → 解码/解析（纯内存）→ 最后才在事务里插入新行，
 * 因此任何解析失败都不会触碰已有数据（导入失败不影响现有演示）。
 */
export function importPptxDeck(db: OfficeDb, input: ImportPptxInput): ImportPptxResult {
  const folderId = assertFolder(db, cleanOptionalText(input.folderId, 80));
  let parsed;
  try {
    const buffer = Buffer.isBuffer(input.pptxBuffer) ? input.pptxBuffer : decodePptxBase64(input.pptxBase64);
    parsed = parsePptx(buffer);
  } catch (error) {
    throw asImportError(error);
  }
  const title = cleanText(input.title, 200) || parsed.title || "导入的演示";
  return db.transaction(() => {
    const row = insertDeck(db, { title, folderId, icon: DEFAULT_ICON, deck: parsed.deck });
    return {
      id: row.id,
      item: rowSummary(row),
      deck: parsed.deck,
      warnings: parsed.warnings,
      bytes: parsed.bytes,
      stats: parsed.stats,
      revision: row.revision,
    };
  });
}

// ------------------------------------------------------------------ 元信息

export interface UpdateDeckPatch {
  title?: unknown;
  folderId?: unknown;
  icon?: unknown;
  starred?: unknown;
  theme?: unknown;
  size?: unknown;
  deck?: unknown;
  content?: unknown;
}

export function updateDeck(db: OfficeDb, id: string, patch: UpdateDeckPatch, expected?: number): DeckMutation {
  const row = requireRow(db, id);
  const current = rowDeck(row);
  let title = row.title;
  if (patch.title !== undefined) {
    title = cleanText(patch.title, 200);
    if (!title) throw new SlidesError("标题不能为空", 400, "bad_title");
  }
  const folderId =
    patch.folderId === undefined ? row.folder_id : patch.folderId === null || patch.folderId === "" ? null : assertFolder(db, cleanText(patch.folderId, 80));
  const icon = patch.icon === undefined ? row.icon : cleanOptionalText(patch.icon, 8) ?? null;
  const starred = patch.starred === undefined ? undefined : patch.starred === true;

  // 整稿保存（编辑器自动保存/撤销）时以 deck 自带的 theme 为准，这样撤销
  // 主题切换也能恢复；只有显式传 theme 时才覆盖。
  let deck: DeckContent;
  const content = patch.deck ?? patch.content;
  if (content !== undefined) {
    deck = normalizeDeck(content, current.theme);
    if (patch.theme !== undefined) deck.theme = resolveThemeInput(patch.theme, deck.theme);
    // Batch 4：分节只能通过整稿 PATCH 修改，这里做严格校验（旧 deck 不带 sections 完全兼容）。
    const rawContent = content && typeof content === "object" && !Array.isArray(content) ? (content as Record<string, unknown>) : undefined;
    // Batch 15：自定义版式同样走严格校验（key 格式 / base / 数量 / 名称唯一）。
    if (rawContent && rawContent.customLayouts !== undefined) {
      const error = customLayoutsError(rawContent.customLayouts);
      if (error) throw new SlidesError(`自定义版式无效：${error}`, 400, "bad_custom_layouts");
      const customLayouts = normalizeCustomLayouts(rawContent.customLayouts);
      if (Object.keys(customLayouts).length) deck.customLayouts = customLayouts;
      else delete deck.customLayouts;
    } else {
      delete deck.customLayouts;
    }
    if (rawContent && rawContent.sections !== undefined) {
      const error = sectionsError(rawContent.sections, deck.slides);
      if (error) throw new SlidesError(`分节无效：${error}`, 400, "bad_sections");
      const sections = normalizeSections(rawContent.sections, deck.slides);
      if (sections.length) deck.sections = sections;
      else delete deck.sections;
    } else {
      // 整稿保存里没有 sections 字段：等价于清除分节（与删除字段语义一致）。
      delete deck.sections;
    }
  } else {
    deck = current;
    if (patch.theme !== undefined) deck.theme = resolveThemeInput(patch.theme, current.theme);
  }
  if (patch.size !== undefined) {
    const nextSize = validateSize(patch.size);
    if (!nextSize) {
      throw new SlidesError("画布尺寸无效：宽 480–1920、高 360–1200，宽高比需在 0.8–2.4 之间", 400, "bad_size");
    }
    deck.size = nextSize;
  }
  if (!deck.slides.length) {
    // 全量替换时至少保留一页，避免出现打不开的空演示。
    deck.slides = [createSlide({ layout: "title", title }, deck.theme, 0)];
  }
  // Batch 6：整稿保存在编辑器里也用于删除元素/撤销——写入后清理指向已不存在页/元素的评论，
  // 与内容写入同一事务（评论表独立，不影响 revision）。
  if (content !== undefined) ensureSlideCommentSchema(db);
  const { row: updated, revision } = commitDeck(
    db,
    row,
    deck,
    expected,
    { title, folderId, icon, starred },
    content !== undefined ? () => pruneOrphanComments(db, row.id, deck) : undefined,
  );
  return { item: rowSummary(updated), deck, revision };
}

/** 移入回收站。返回更新后的 item（`item.revision` 即新版本号）。 */
export function trashDeck(db: OfficeDb, id: string, expected?: number): OfficeItemSummary {
  const row = requireRow(db, id);
  const now = nowIso();
  const { revision } = withRevisionWrite(db, "office_slides", row.id, expected, () => {
    db.run("UPDATE office_slides SET trashed = 1, trashed_at = ?, updated_at = ? WHERE id = ?", now, now, row.id);
  });
  return rowSummary({ ...row, trashed: 1, trashed_at: now, updated_at: now, revision });
}

export function restoreDeck(db: OfficeDb, id: string, expected?: number): DeckMutation {
  const row = requireRow(db, id);
  const now = nowIso();
  const { revision } = withRevisionWrite(db, "office_slides", row.id, expected, () => {
    db.run("UPDATE office_slides SET trashed = 0, trashed_at = NULL, updated_at = ? WHERE id = ?", now, row.id);
  });
  const updated: DeckRow = { ...row, trashed: 0, trashed_at: null, updated_at: now, revision };
  return { item: rowSummary(updated), deck: rowDeck(updated), revision };
}

/**
 * 回收站删除：默认软删除（可恢复），`force` 彻底删除。
 * 彻底删除不可逆，`revision` 返回「本次删除对应的版本号」（库中已无该行）。
 */
export function deleteDeck(db: OfficeDb, id: string, force = false, expected?: number): { trashed: boolean; deleted: boolean; revision: number } {
  const row = requireRow(db, id);
  // Batch 6：评论是独立表，彻底删除演示时在同一事务里级联清空（回收站保留，恢复后仍在）。
  ensureSlideCommentSchema(db);
  return db.transaction(() => {
    assertExpectedRevision(db, "office_slides", row.id, expected);
    if (row.trashed !== 1 && !force) {
      const now = nowIso();
      db.run("UPDATE office_slides SET trashed = 1, trashed_at = ?, updated_at = ? WHERE id = ?", now, now, row.id);
      const revision = bumpRevision(db, "office_slides", row.id);
      return { trashed: true, deleted: false, revision };
    }
    const revision = readRevision(row) + 1;
    db.run("DELETE FROM office_slides WHERE id = ?", row.id);
    db.run("DELETE FROM office_slide_comments WHERE deck_id = ?", row.id);
    return { trashed: false, deleted: true, revision };
  });
}

// ---------------------------------------------------------------- 幻灯片操作

function insertSlideAt(deck: DeckContent, slide: Slide, index: number): number {
  const target = intValue(index, deck.slides.length, 0, deck.slides.length);
  deck.slides.splice(target, 0, slide);
  return target;
}

export interface AddSlideInput extends SlideSpec {
  index?: unknown;
  copyFrom?: unknown;
}

export interface SlideMutation {
  slide: Slide;
  index: number;
  item: OfficeItemSummary;
  deck: DeckContent;
  revision: number;
}

export function addSlide(db: OfficeDb, id: string, input: AddSlideInput, expected?: number): SlideMutation {
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  if (deck.slides.length >= MAX_SLIDES) throw new SlidesError(`单份演示最多 ${MAX_SLIDES} 页`, 400, "too_many_slides");
  const copyFrom = cleanText(input.copyFrom, 64);
  let slide: Slide;
  let index: number;
  if (copyFrom) {
    const source = requireSlide(deck, copyFrom);
    slide = cloneSlide(source.slide);
    index = intValue(input.index, source.index + 1, 0, deck.slides.length);
  } else {
    // 新建页继承该版式的布局默认样式（背景、标题/正文样式、强调色）。
    // Batch 15：layout 也可以是自定义版式 key（按 base 版式生成元素 + 自定义样式）。
    const layout = resolveSlideLayoutForDeck(deck, input.layout);
    const style = resolveLayoutStyle(deck, layout);
    const base = layoutBaseOf(deck.customLayouts, layout);
    slide = createSlide({ ...input, layout: base }, deck.theme, deck.slides.length, deck.size, style);
    slide.layout = layout;
    index = intValue(input.index, deck.slides.length, 0, deck.slides.length);
  }
  insertSlideAt(deck, slide, index);
  const { row: updated, revision } = commitDeck(db, row, deck, expected);
  return { slide, index, item: rowSummary(updated), deck, revision };
}

export interface UpdateSlidePatch {
  layout?: unknown;
  background?: unknown;
  notes?: unknown;
  transition?: unknown;
  index?: unknown;
  /** Batch 11：隐藏 / 显示该页（true = 放映、打印、HTML 导出跳过）。 */
  hidden?: unknown;
  elements?: unknown;
}

export function updateSlide(db: OfficeDb, id: string, slideId: string, patch: UpdateSlidePatch, expected?: number): SlideMutation {
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  const { slide: currentSlide, index } = requireSlide(deck, slideId);
  let slide = currentSlide;
  if (patch.layout !== undefined) {
    // Batch 15：切到自定义版式时按 base 版式生成占位符 + 使用自定义样式。
    const nextLayout = resolveSlideLayoutForDeck(deck, patch.layout);
    if (nextLayout !== slide.layout) {
      const style = resolveLayoutStyle(deck, nextLayout);
      // 切换版式：继承新布局的默认标题/正文样式与强调色（元素上显式给出的字段保留）。
      slide = inheritLayoutStyle({ ...slide, layout: nextLayout }, style, deck.theme);
      // Batch 10：保留占位符元素的内容，只更新为新版式占位符的位置尺寸与样式；
      // 缺少 title/body 占位符时自动补一个（旧 deck 会把已有文本认领为占位符）。
      slide = switchLayoutPlaceholders(slide, nextLayout, style, deck.size, deck.customLayouts);
      Object.assign(deck.slides[index], slide);
    }
  }
  // 切换版式时内容被合并回 deck 里的对象：后续字段 patch 必须落在这个对象上，
  // 否则「切换版式 + 同时改背景/备注/隐藏」的组合只有版式会生效。
  slide = deck.slides[index];
  if (patch.background !== undefined) {
    if (patch.background === null) delete slide.background;
    else {
      const background = normalizeBackground(patch.background);
      if (!background) throw new SlidesError("背景格式无效（需要颜色、渐变或图片 URL）", 400, "bad_background");
      slide.background = background;
    }
  }
  if (patch.notes !== undefined) slide.notes = rawText(patch.notes, MAX_NOTES).trim();
  if (patch.transition !== undefined) slide.transition = resolveTransition(patch.transition);
  // Batch 11：隐藏页开关（true 写字段，false / null 删除字段，与规范化语义一致）。
  if (patch.hidden !== undefined) {
    if (patch.hidden === true) slide.hidden = true;
    else if (patch.hidden === false || patch.hidden === null) delete slide.hidden;
    else throw new SlidesError("hidden 需要布尔值：true 隐藏该页，false 显示该页", 400, "bad_hidden");
  }
  let nextIndex = index;
  if (patch.index !== undefined) {
    nextIndex = intValue(patch.index, index, 0, deck.slides.length - 1);
    if (nextIndex !== index) {
      deck.slides.splice(index, 1);
      deck.slides.splice(nextIndex, 0, slide);
    }
  }
  const { row: updated, revision } = commitDeck(db, row, deck, expected);
  return { slide, index: nextIndex, item: rowSummary(updated), deck, revision };
}

// ------------------------------------------------------ 母版 / 布局编辑（Round 6）

/** 已知版式 id 的中文列表（内置 + 自定义名称），用于错误提示。 */
function knownLayoutLabels(deck: DeckContent): string {
  const builtin = Object.values(LAYOUT_LABELS).join(" / ");
  const custom = Object.values(deck.customLayouts ?? {}).map((layout) => layout.name);
  return custom.length ? `${builtin}；自定义：${custom.join(" / ")}` : builtin;
}

/**
 * Batch 15：把 slide.layout / HTTP 里的 layout 参数解析为「该 deck 已知的版式 id」。
 * 内置 id 直接通过；自定义 key 必须真实存在。未知值抛中文 400。
 */
function requireLayoutIdOfDeck(deck: DeckContent, value: unknown): SlideLayoutId {
  const text = cleanText(value, 60);
  if (isBuiltinLayoutId(text)) return text;
  const customKey = normalizeCustomLayoutKey(text);
  if (customKey && deck.customLayouts?.[customKey]) return customKey;
  throw new SlidesError(`版式不存在：${text || "（空）"}；可用版式：${knownLayoutLabels(deck)}`, 400, "bad_layout");
}

/**
 * 宽松解析「新建页 / 切换页版式」输入：已知自定义 key 用自定义版式，
 * 其余（含未知值）沿用旧行为回退内置版式（`resolveLayout` 兜底 title_content）。
 */
function resolveSlideLayoutForDeck(deck: DeckContent, value: unknown): SlideLayoutId {
  const text = cleanText(value, 60);
  const customKey = normalizeCustomLayoutKey(text);
  if (customKey && deck.customLayouts?.[customKey]) return customKey;
  return resolveLayout(value);
}

function layoutNumber(value: unknown, label: string, min: number, max: number): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new SlidesError(`${label}无效：需要 ${min}–${max} 之间的数字`, 400, "bad_layout_field");
  }
  return Math.round(number * 10) / 10;
}

function layoutColor(value: unknown, label: string): string {
  const color = cleanColor(value);
  if (!color) throw new SlidesError(`${label}无效：需要 CSS 颜色（如 #2f7cf6 或 linear-gradient(...)）`, 400, "bad_layout_field");
  return color;
}

function nestedStyleObject(input: unknown, label: string): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new SlidesError(`${label} 需要对象（字段可局部更新，传 null 清除）`, 400, "bad_layout_field");
  }
  return input as Record<string, unknown>;
}

function mergeTitleStyle(current: LayoutTitleStyle | undefined, input: unknown): LayoutTitleStyle | undefined {
  if (input === null) return undefined;
  const raw = nestedStyleObject(input, "titleStyle");
  const style: LayoutTitleStyle = { ...(current ?? {}) };
  if ("fontSize" in raw) {
    if (raw.fontSize === null) delete style.fontSize;
    else style.fontSize = layoutNumber(raw.fontSize, "标题字号", 6, 200);
  }
  if ("color" in raw) {
    if (raw.color === null) delete style.color;
    else style.color = layoutColor(raw.color, "标题颜色");
  }
  if ("bold" in raw) {
    if (raw.bold === null) delete style.bold;
    else if (typeof raw.bold !== "boolean") throw new SlidesError("标题加粗需要布尔值（true/false）", 400, "bad_layout_field");
    else style.bold = raw.bold;
  }
  if ("align" in raw) {
    if (raw.align === null) delete style.align;
    else if (raw.align !== "left" && raw.align !== "center" && raw.align !== "right") {
      throw new SlidesError("标题对齐只能是 left / center / right", 400, "bad_layout_field");
    } else style.align = raw.align;
  }
  return Object.keys(style).length ? style : undefined;
}

function mergeBodyStyle(current: LayoutBodyStyle | undefined, input: unknown): LayoutBodyStyle | undefined {
  if (input === null) return undefined;
  const raw = nestedStyleObject(input, "bodyStyle");
  const style: LayoutBodyStyle = { ...(current ?? {}) };
  if ("fontSize" in raw) {
    if (raw.fontSize === null) delete style.fontSize;
    else style.fontSize = layoutNumber(raw.fontSize, "正文字号", 6, 200);
  }
  if ("color" in raw) {
    if (raw.color === null) delete style.color;
    else style.color = layoutColor(raw.color, "正文颜色");
  }
  if ("align" in raw) {
    if (raw.align === null) delete style.align;
    else if (raw.align !== "left" && raw.align !== "center" && raw.align !== "right") {
      throw new SlidesError("正文对齐只能是 left / center / right", 400, "bad_layout_field");
    } else style.align = raw.align;
  }
  if ("lineHeight" in raw) {
    if (raw.lineHeight === null) delete style.lineHeight;
    else style.lineHeight = layoutNumber(raw.lineHeight, "正文行高", 0.6, 4);
  }
  return Object.keys(style).length ? style : undefined;
}

/**
 * Batch 10：占位符几何的严格合并（PATCH 局部更新；字段 null 恢复该版式的默认占位符值）。
 * 坐标/宽高按设计画布 960×540 校验：x 0–960、y 0–540、w 16–1920、h 16–1080。
 */
function mergePlaceholderBox(
  current: { x: number; y: number; w: number; h: number; textStyle?: LayoutPlaceholderTextStyle } | undefined,
  input: unknown,
  baseLayout: SlideLayout,
  role: PlaceholderRole,
): { x: number; y: number; w: number; h: number; textStyle?: LayoutPlaceholderTextStyle } | undefined {
  if (input === null) return undefined;
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new SlidesError(`${PLACEHOLDER_LABELS[role]}需要对象 {x,y,w,h}（传 null 移除）`, 400, "bad_layout_field");
  }
  const raw = input as Record<string, unknown>;
  const defaults = DEFAULT_LAYOUT_PLACEHOLDERS[baseLayout];
  const base = current ?? defaults[role === "footer" ? "body" : role];
  const fallback = defaults[role === "footer" ? "body" : role];
  const pick = (
    key: "x" | "y" | "w" | "h",
    label: string,
    min: number,
    max: number,
  ): number => {
    if (!(key in raw)) return base[key];
    if (raw[key] === null) return fallback[key];
    const number = Number(raw[key]);
    if (!Number.isFinite(number) || number < min || number > max) {
      throw new SlidesError(`${PLACEHOLDER_LABELS[role]} ${label}无效：需要 ${min}–${max} 之间的数字`, 400, "bad_layout_field");
    }
    return Math.round(number);
  };
  const next: { x: number; y: number; w: number; h: number; textStyle?: LayoutPlaceholderTextStyle } = {
    x: pick("x", "x", 0, MAX_PLACEHOLDER_X),
    y: pick("y", "y", 0, MAX_PLACEHOLDER_Y),
    w: pick("w", "宽", MIN_PLACEHOLDER_W, MAX_PLACEHOLDER_W),
    h: pick("h", "高", MIN_PLACEHOLDER_H, MAX_PLACEHOLDER_H),
  };
  if ("textStyle" in raw) {
    if (raw.textStyle === null) {
      // 显式 null 清除占位符文字样式覆盖。
    } else {
      const merged = mergePlaceholderTextStyle(base.textStyle, raw.textStyle, PLACEHOLDER_LABELS[role]);
      if (merged) next.textStyle = merged;
    }
  } else if (base.textStyle) {
    next.textStyle = { ...base.textStyle };
  }
  return next;
}

/** 占位符文字样式覆盖的严格合并（字段 null 清除；空对象整体移除）。 */
function mergePlaceholderTextStyle(
  current: LayoutPlaceholderTextStyle | undefined,
  input: unknown,
  label: string,
): LayoutPlaceholderTextStyle | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new SlidesError(`${label}的文字样式需要对象（字段可局部更新，传 null 清除）`, 400, "bad_layout_field");
  }
  const raw = input as Record<string, unknown>;
  const style: LayoutPlaceholderTextStyle = { ...(current ?? {}) };
  if ("fontSize" in raw) {
    if (raw.fontSize === null) delete style.fontSize;
    else style.fontSize = layoutNumber(raw.fontSize, `${label}字号`, 6, 200);
  }
  if ("color" in raw) {
    if (raw.color === null) delete style.color;
    else style.color = layoutColor(raw.color, `${label}文字颜色`);
  }
  if ("bold" in raw) {
    if (raw.bold === null) delete style.bold;
    else if (typeof raw.bold !== "boolean") throw new SlidesError(`${label}加粗需要布尔值（true/false）`, 400, "bad_layout_field");
    else style.bold = raw.bold;
  }
  if ("align" in raw) {
    if (raw.align === null) delete style.align;
    else if (raw.align !== "left" && raw.align !== "center" && raw.align !== "right") {
      throw new SlidesError(`${label}对齐只能是 left / center / right`, 400, "bad_layout_field");
    } else style.align = raw.align;
  }
  if ("lineHeight" in raw) {
    if (raw.lineHeight === null) delete style.lineHeight;
    else style.lineHeight = layoutNumber(raw.lineHeight, `${label}行高`, 0.6, 4);
  }
  return Object.keys(style).length ? style : undefined;
}

const PLACEHOLDER_LABELS: Readonly<Record<PlaceholderRole, string>> = {
  title: "标题占位符",
  body: "正文占位符",
  footer: "页脚占位符",
};

/** 局部合并版式占位符表：null 移除角色，对象局部更新，空表整体移除。 */
function mergeLayoutPlaceholders(
  current: SlideLayoutStyle["placeholders"] | undefined,
  input: unknown,
  baseLayout: SlideLayout,
): SlideLayoutStyle["placeholders"] | undefined {
  if (input === null) return undefined;
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new SlidesError("placeholders 需要对象：{title?,body?,footer?}（每个角色为 {x,y,w,h,textStyle?} 或 null）", 400, "bad_layout_field");
  }
  const raw = input as Record<string, unknown>;
  const placeholders: SlideLayoutStyle["placeholders"] = {};
  for (const role of PLACEHOLDER_ROLES) {
    if (!(role in raw)) {
      if (current?.[role]) placeholders[role] = { ...current[role] };
      continue;
    }
    const merged = mergePlaceholderBox(current?.[role], raw[role], baseLayout, role);
    if (merged) placeholders[role] = merged;
  }
  return Object.keys(placeholders).length ? placeholders : undefined;
}

/** 局部合并布局样式补丁：null 清除字段，嵌套样式局部字段更新，空样式整体移除。 */
function mergeLayoutStylePatch(
  current: SlideLayoutStyle | undefined,
  patch: Record<string, unknown>,
  baseLayout: SlideLayout,
): SlideLayoutStyle | undefined {
  const style: SlideLayoutStyle = JSON.parse(JSON.stringify(current ?? {})) as SlideLayoutStyle;
  if ("background" in patch) {
    if (patch.background === null) delete style.background;
    else {
      const background = normalizeBackground(patch.background);
      if (!background) throw new SlidesError("布局背景格式无效（需要颜色、渐变或图片 URL）", 400, "bad_layout_field");
      style.background = background;
    }
  }
  if ("titleStyle" in patch) {
    const next = mergeTitleStyle(style.titleStyle, patch.titleStyle);
    if (next) style.titleStyle = next;
    else delete style.titleStyle;
  }
  if ("bodyStyle" in patch) {
    const next = mergeBodyStyle(style.bodyStyle, patch.bodyStyle);
    if (next) style.bodyStyle = next;
    else delete style.bodyStyle;
  }
  if ("accentColor" in patch) {
    if (patch.accentColor === null) delete style.accentColor;
    else style.accentColor = layoutColor(patch.accentColor, "强调色");
  }
  if ("placeholders" in patch) {
    const next = mergeLayoutPlaceholders(style.placeholders, patch.placeholders, baseLayout);
    if (next) style.placeholders = next;
    else delete style.placeholders;
  }
  // Batch 11：母版页脚文本（null / 空串清除；超长给中文 400，不静默截断）。
  if ("footerText" in patch) {
    if (patch.footerText === null || patch.footerText === undefined || patch.footerText === "") {
      delete style.footerText;
    } else if (typeof patch.footerText !== "string") {
      throw new SlidesError("页脚文本需要字符串（null 清除）", 400, "bad_layout_field");
    } else {
      const footerText = patch.footerText.trim();
      if (footerText.length > MAX_FOOTER_TEXT) {
        throw new SlidesError(`页脚文本最多 ${MAX_FOOTER_TEXT} 字`, 400, "bad_layout_field");
      }
      if (footerText) style.footerText = footerText;
      else delete style.footerText;
    }
  }
  return Object.keys(style).length ? style : undefined;
}

export interface LayoutMutation extends DeckMutation {
  layoutId: SlideLayoutId;
  /** 更新后的布局样式；重置 / 空样式时为 undefined（自定义版式返回「有效样式」）。 */
  layout?: SlideLayoutStyle;
  /** Batch 15：自定义版式的定义（更新自定义版式时返回）。 */
  customLayout?: DeckCustomLayout;
  /** Batch 15：自定义版式的基础内置版式（更新自定义版式时返回）。 */
  baseLayout?: SlideLayout;
  /** 中文摘要，供 HTTP / Agent 工具直接返回。 */
  layoutSummary: string;
}

/**
 * 更新某个版式的母版样式（背景 / 标题样式 / 正文样式 / 强调色）。
 * 只更新 `deck.layouts[layoutId]`，已有页面在渲染/导出时动态继承；
 * 页面若设置了自己的背景/字号，则元素级属性优先。
 *
 * Batch 15：`layoutId` 也可以是已存在的自定义版式 key——此时只允许
 * titleStyle / bodyStyle / placeholders / footerText（背景与强调色跟随 base 版式），
 * 写入 `deck.customLayouts[key]`；返回的 `layout` 是该自定义版式的**有效样式**。
 */
export function updateLayout(
  db: OfficeDb,
  id: string,
  layoutIdInput: unknown,
  patchInput: unknown,
  expected?: number,
): LayoutMutation {
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  const layoutId = requireLayoutIdOfDeck(deck, layoutIdInput);
  const patch = objectBody(patchInput);
  const baseLayout = layoutBaseOf(deck.customLayouts, layoutId);
  if (isCustomLayoutId(layoutId)) {
    const forbidden = (["background", "accentColor"] as const).find((key) => key in patch);
    if (forbidden) {
      throw new SlidesError(
        `自定义版式不能单独设置${forbidden === "background" ? "背景" : "强调色"}：它们跟随基础版式「${LAYOUT_LABELS[baseLayout]}」，请用 layoutId=${baseLayout} 修改基础版式，或把字段传 null 忽略`,
        400,
        "bad_layout_field",
      );
    }
    if (!CUSTOM_LAYOUT_STYLE_KEYS.some((key) => key in patch) && !("name" in patch)) {
      throw new SlidesError(
        "自定义版式缺少可更新字段：name / titleStyle / bodyStyle / placeholders / footerText（字段 null 清除）",
        400,
        "bad_layout",
      );
    }
    const current = deck.customLayouts![layoutId]!;
    // Batch 15：支持「改名」——key / base 不变，因此使用该版式的页面完全不受影响。
    let nextName = current.name;
    if ("name" in patch) {
      if (patch.name === null) throw new SlidesError("自定义版式名称不能为空（改名字段不能传 null）", 400, "bad_custom_layout");
      if (typeof patch.name !== "string") throw new SlidesError("自定义版式名称需要字符串", 400, "bad_custom_layout");
      const rawName = patch.name.trim();
      if (!rawName) throw new SlidesError("自定义版式名称不能为空（1–40 字）", 400, "bad_custom_layout");
      if (rawName.length > MAX_CUSTOM_LAYOUT_NAME) {
        throw new SlidesError(`自定义版式名称最多 ${MAX_CUSTOM_LAYOUT_NAME} 字`, 400, "bad_custom_layout");
      }
      const duplicated = Object.entries(deck.customLayouts ?? {}).some(
        ([key, layout]) => key !== layoutId && layout.name === rawName,
      );
      if (duplicated) throw new SlidesError(`自定义版式名称已存在：${rawName}`, 400, "duplicate_custom_layout");
      nextName = cleanText(rawName, MAX_CUSTOM_LAYOUT_NAME);
    }
    const merged = mergeLayoutStylePatch(
      {
        titleStyle: current.titleStyle,
        bodyStyle: current.bodyStyle,
        placeholders: current.placeholders,
        footerText: current.footerText,
      },
      patch,
      baseLayout,
    ) ?? {};
    const nextCustom: DeckCustomLayout = { name: nextName, base: current.base };
    if (merged.titleStyle) nextCustom.titleStyle = merged.titleStyle;
    if (merged.bodyStyle) nextCustom.bodyStyle = merged.bodyStyle;
    if (merged.placeholders) nextCustom.placeholders = merged.placeholders;
    if (merged.footerText) nextCustom.footerText = merged.footerText;
    deck.customLayouts = { ...(deck.customLayouts ?? {}), [layoutId]: nextCustom };
    // Batch 10：占位符元素同步新样式（位置只在新建页 / 切换版式时写入，避免整稿搬动）。
    applyPlaceholderInheritance(deck);
    const { row: updated, revision } = commitDeck(db, row, deck, expected);
    const effective = resolveLayoutStyle(deck, layoutId);
    return {
      item: rowSummary(updated),
      deck,
      revision,
      layoutId,
      ...(effective ? { layout: effective } : {}),
      customLayout: nextCustom,
      baseLayout,
      layoutSummary: customLayoutSummary(nextCustom),
    };
  }
  if (!LAYOUT_STYLE_KEYS.some((key) => key in patch)) {
    throw new SlidesError(
      "缺少布局样式字段：background / titleStyle / bodyStyle / accentColor / placeholders / footerText",
      400,
      "bad_layout",
    );
  }
  const nextStyle = mergeLayoutStylePatch(deck.layouts?.[layoutId], patch, layoutId);
  const layouts: DeckLayouts = { ...(deck.layouts ?? {}) };
  if (nextStyle) layouts[layoutId] = nextStyle;
  else delete layouts[layoutId];
  if (Object.keys(layouts).length) deck.layouts = layouts;
  else delete deck.layouts;
  // Batch 10：占位符元素同步新样式（位置只在新建页 / 切换版式时写入，避免整稿搬动）。
  applyPlaceholderInheritance(deck);
  const { row: updated, revision } = commitDeck(db, row, deck, expected);
  return {
    item: rowSummary(updated),
    deck,
    revision,
    layoutId,
    ...(nextStyle ? { layout: nextStyle } : {}),
    layoutSummary: layoutStyleSummary(nextStyle),
  };
}

/** 重置某个内置版式的母版样式（没有任何布局样式时是幂等 no-op，不递增 revision）。 */
export function resetLayout(db: OfficeDb, id: string, layoutIdInput: unknown, expected?: number): LayoutMutation {
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  const layoutId = requireLayoutIdOfDeck(deck, layoutIdInput);
  if (isCustomLayoutId(layoutId)) {
    throw new SlidesError(
      `「${deck.customLayouts?.[layoutId]?.name ?? layoutId}」是自定义版式：重置样式请用 PATCH 把 titleStyle/bodyStyle/placeholders/footerText 传 null；删除请用 DELETE /layouts/${encodeURIComponent(layoutId)}`,
      400,
      "bad_layout",
    );
  }
  if (!deck.layouts?.[layoutId]) {
    const current = assertExpectedRevision(db, "office_slides", row.id, expected);
    return {
      item: rowSummary({ ...row, revision: current }),
      deck,
      revision: current,
      layoutId,
      layoutSummary: layoutStyleSummary(undefined),
    };
  }
  const layouts: DeckLayouts = { ...deck.layouts };
  delete layouts[layoutId];
  if (Object.keys(layouts).length) deck.layouts = layouts;
  else delete deck.layouts;
  const { row: updated, revision } = commitDeck(db, row, deck, expected);
  return {
    item: rowSummary(updated),
    deck,
    revision,
    layoutId,
    layoutSummary: layoutStyleSummary(undefined),
  };
}

// ------------------------------------------------------ 自定义版式（Batch 15）

export interface CreateCustomLayoutInput {
  /** 可选 key（`custom:<slug>`）；缺省时服务端生成 `custom:lay_…`。 */
  key?: unknown;
  name?: unknown;
  base?: unknown;
}

export interface CustomLayoutMutation extends DeckMutation {
  layoutId: CustomLayoutId;
  customLayout: DeckCustomLayout;
  layoutSummary: string;
}

/**
 * 新建自定义版式：从 `base` 内置版式**克隆当前布局样式 / 占位符 / 页脚文本**，
 * 生成 `deck.customLayouts[custom:<slug>]`。限制：最多 20 个、名称 1–40 字且不重复、
 * key 必须合法且唯一、base 必须是 8 个内置版式之一。写操作带 revision。
 */
export function createCustomLayout(
  db: OfficeDb,
  id: string,
  input: CreateCustomLayoutInput,
  expected?: number,
): CustomLayoutMutation {
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  const existing = Object.values(deck.customLayouts ?? {});
  if (existing.length >= MAX_CUSTOM_LAYOUTS) {
    throw new SlidesError(`自定义版式最多 ${MAX_CUSTOM_LAYOUTS} 个（当前 ${existing.length} 个）`, 400, "too_many_custom_layouts");
  }
  const rawName = typeof input.name === "string" ? input.name : "";
  const name = cleanText(rawName, MAX_CUSTOM_LAYOUT_NAME);
  if (!name) throw new SlidesError("自定义版式需要名称（1–40 字）", 400, "bad_custom_layout");
  if (rawName.trim().length > MAX_CUSTOM_LAYOUT_NAME) {
    throw new SlidesError(`自定义版式名称最多 ${MAX_CUSTOM_LAYOUT_NAME} 字`, 400, "bad_custom_layout");
  }
  if (existing.some((layout) => layout.name === name)) {
    throw new SlidesError(`自定义版式名称已存在：${name}`, 400, "duplicate_custom_layout");
  }
  const baseText = cleanText(input.base, 40);
  if (!isBuiltinLayoutId(baseText)) {
    throw new SlidesError(
      `基础版式无效：${baseText || "（空）"}；必须是 8 个内置版式之一（${Object.values(LAYOUT_LABELS).join(" / ")}）`,
      400,
      "bad_custom_layout",
    );
  }
  const base: SlideLayout = baseText;
  let key: CustomLayoutId;
  if (input.key !== undefined && input.key !== null && String(input.key).trim() !== "") {
    const normalized = normalizeCustomLayoutKey(input.key);
    if (!normalized) {
      throw new SlidesError(
        "自定义版式 key 无效：需要 custom:<1–48 位小写字母、数字、下划线或连字符>（例如 custom:cover2）",
        400,
        "bad_custom_layout",
      );
    }
    if (deck.customLayouts?.[normalized]) {
      throw new SlidesError(`自定义版式 key 已存在：${normalized}`, 400, "duplicate_custom_layout");
    }
    key = normalized;
  } else {
    key = createCustomLayoutKey(new Set(Object.keys(deck.customLayouts ?? {})));
  }
  const definition = customLayoutFromBase(key, name, base, deck.layouts?.[base]);
  deck.customLayouts = { ...(deck.customLayouts ?? {}), [key]: definition };
  const { row: updated, revision } = commitDeck(db, row, deck, expected);
  return {
    item: rowSummary(updated),
    deck,
    revision,
    layoutId: key,
    customLayout: definition,
    layoutSummary: customLayoutSummary(definition),
  };
}

export interface DeleteCustomLayoutResult extends DeckMutation {
  layoutId: CustomLayoutId;
  /** 被删除自定义版式的展示名。 */
  name: string;
  /** 回退到的基础版式。 */
  base: SlideLayout;
  /** 使用该自定义版式、已回退到 base 版式的页面 id。 */
  fallbackSlideIds: string[];
}

/**
 * 删除自定义版式：内置版式不可删除（服务层防御性拒绝）。使用该版式的页面
 * **回退到它的 base 版式**（`slide.layout = base`，占位符位置与样式随之切换，内容保留），
 * 一次事务内完成，页面不会残留不存在的版式 id。
 */
export function deleteCustomLayout(
  db: OfficeDb,
  id: string,
  layoutIdInput: unknown,
  expected?: number,
): DeleteCustomLayoutResult {
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  const text = cleanText(layoutIdInput, 60);
  if (isBuiltinLayoutId(text)) {
    throw new SlidesError(`内置版式不能删除：${LAYOUT_LABELS[text]}（8 个内置版式固定可用）`, 400, "builtin_layout");
  }
  const key = normalizeCustomLayoutKey(text);
  if (!key) {
    throw new SlidesError(`版式 id 无效：${text || "（空）"}（自定义版式形如 custom:cover2）`, 400, "bad_layout");
  }
  const definition = deck.customLayouts?.[key];
  if (!definition) throw new SlidesError(`自定义版式不存在：${key}`, 404, "layout_not_found");
  const layouts = { ...(deck.customLayouts ?? {}) };
  delete layouts[key];
  if (Object.keys(layouts).length) deck.customLayouts = layouts;
  else delete deck.customLayouts;
  // 使用该版式的页面回退到 base 版式：保留页面内容，占位符位置 / 样式切换到 base。
  const fallbackSlideIds: string[] = [];
  const base = definition.base;
  const style = deck.layouts?.[base];
  deck.slides = deck.slides.map((slide) => {
    if (slide.layout !== key) return slide;
    fallbackSlideIds.push(slide.id);
    const switched = switchLayoutPlaceholders(inheritLayoutStyle({ ...slide, layout: base }, style, deck.theme), base, style, deck.size);
    return switched;
  });
  applyPlaceholderInheritance(deck);
  const { row: updated, revision } = commitDeck(db, row, deck, expected);
  return {
    item: rowSummary(updated),
    deck,
    revision,
    layoutId: key,
    name: definition.name,
    base,
    fallbackSlideIds,
  };
}

/** 自定义版式 / 内置版式的中文摘要（列表、工具输出共用）。 */
export function customLayoutLabel(deck: DeckContent, layoutId: SlideLayoutId): string {
  return layoutLabelOf(deck, layoutId);
}

export function deleteSlide(db: OfficeDb, id: string, slideId: string, expected?: number): DeckMutation & { slideId: string } {
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  const { index } = requireSlide(deck, slideId);
  if (deck.slides.length <= 1) throw new SlidesError("演示文稿至少保留一页", 400, "last_slide");
  deck.slides.splice(index, 1);
  // Batch 4：被删除的页同步从分节里移除（空节保留，交回前端决定是否删除）。
  reconcileSections(deck);
  // Batch 6：页评论（线程 + 回复）与页一起在同一事务内级联删除。
  ensureSlideCommentSchema(db);
  const { row: updated, revision } = commitDeck(db, row, deck, expected, {}, () =>
    deleteCommentsForSlide(db, row.id, slideId),
  );
  return { slideId, item: rowSummary(updated), deck, revision };
}

export function duplicateSlide(db: OfficeDb, id: string, slideId: string, expected?: number): SlideMutation {
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  if (deck.slides.length >= MAX_SLIDES) throw new SlidesError(`单份演示最多 ${MAX_SLIDES} 页`, 400, "too_many_slides");
  const { slide: source, index } = requireSlide(deck, slideId);
  const slide = cloneSlide(source);
  deck.slides.splice(index + 1, 0, slide);
  const { row: updated, revision } = commitDeck(db, row, deck, expected);
  return { slide, index: index + 1, item: rowSummary(updated), deck, revision };
}

export function reorderSlides(db: OfficeDb, id: string, order: unknown, expected?: number): DeckMutation {
  if (!Array.isArray(order)) throw new SlidesError("order 必须是幻灯片 id 数组", 400, "bad_order");
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  const ids = order.map((item) => cleanText(item, 64)).filter(Boolean);
  const existing = deck.slides.map((slide) => slide.id);
  if (ids.length !== existing.length || new Set(ids).size !== ids.length || existing.some((sid) => !ids.includes(sid))) {
    throw new SlidesError("order 必须且只能包含每一页幻灯片的 id", 400, "bad_order");
  }
  const byId = new Map(deck.slides.map((slide) => [slide.id, slide]));
  deck.slides = ids.map((sid) => byId.get(sid)!);
  // Batch 4：分节内页顺序跟随新的整稿页序（分组成员关系不变）。
  reconcileSections(deck);
  const { row: updated, revision } = commitDeck(db, row, deck, expected);
  return { item: rowSummary(updated), deck, revision };
}

// ------------------------------------------------------------------ 元素操作

function usedElementIds(slide: Slide, except?: string): Set<string> {
  return new Set(slide.elements.filter((element) => element.id !== except).map((element) => element.id));
}

// ------------------------------------------- 元素超链接 / 动作（Batch 10）

/** 元素链接输入严格校验（新增元素 / PATCH 元素使用）：非法给中文 400 `bad_link`。 */
function assertElementLinkInput(rawElement: unknown, deck: DeckContent): void {
  const raw = objectBody(rawElement);
  if (raw.link === undefined) return;
  const error = elementLinkError(raw.link, deck.slides);
  if (error) throw new SlidesError(`元素超链接无效：${error}`, 400, "bad_link");
}

/** 某个元素输入是否显式带有效链接（null / undefined 不算）。 */
function rawLinkPresent(rawElement: unknown): boolean {
  const raw = objectBody(rawElement);
  return raw.link !== null && raw.link !== undefined && typeof raw.link === "object";
}

function slideLinkCount(slide: Slide, exceptId?: string): number {
  return slide.elements.filter((element) => element.id !== exceptId && element.link).length;
}

function deckLinkCount(deck: DeckContent): number {
  return deck.slides.reduce((sum, slide) => sum + slide.elements.filter((element) => element.link).length, 0);
}

/** 链接数量上限：每页 ≤20、全 deck ≤200（新增 / 修改元素时校验）。 */
function assertLinkBudget(deck: DeckContent, slide: Slide, added: number, exceptId?: string): void {
  if (!added) return;
  if (slideLinkCount(slide, exceptId) + added > MAX_LINKED_ELEMENTS_PER_SLIDE) {
    throw new SlidesError(`单页最多 ${MAX_LINKED_ELEMENTS_PER_SLIDE} 个带链接元素`, 400, "too_many_links");
  }
  if (deckLinkCount(deck) + added > MAX_LINKS_PER_DECK) {
    throw new SlidesError(`单份演示最多 ${MAX_LINKS_PER_DECK} 个元素链接`, 400, "too_many_links");
  }
}

export interface AddElementsResult {
  elements: SlideElement[];
  item: OfficeItemSummary;
  deck: DeckContent;
  slideId: string;
  revision: number;
}

export function addElements(db: OfficeDb, id: string, slideId: string, input: unknown, expected?: number): AddElementsResult {
  const body = objectBody(input);
  const rawList: unknown[] = Array.isArray(body.elements)
    ? body.elements
    : Array.isArray(input)
      ? (input as unknown[])
      : body.element !== undefined
        ? [body.element]
        : body.type !== undefined || body.text !== undefined || body.paragraphs !== undefined
          ? [body]
          : [];
  if (!rawList.length) throw new SlidesError("缺少要添加的元素（element 或 elements）", 400, "bad_element");
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  const { slide } = requireSlide(deck, slideId);
  if (slide.elements.length + rawList.length > MAX_ELEMENTS_PER_SLIDE) {
    throw new SlidesError(`单页最多 ${MAX_ELEMENTS_PER_SLIDE} 个元素`, 400, "too_many_elements");
  }
  // Batch 10：元素链接严格校验（http(s) / 目标页真实存在）+ 每页/全稿数量上限。
  let incomingLinks = 0;
  for (const raw of rawList) {
    assertElementLinkInput(raw, deck);
    if (rawLinkPresent(raw)) incomingLinks += 1;
  }
  assertLinkBudget(deck, slide, incomingLinks);
  const used = usedElementIds(slide);
  const added: SlideElement[] = [];
  let nextOrder = nextAnimationOrder(slide.elements);
  for (const raw of rawList) {
    // Batch 4：新增表格时同样严格校验合并单元格（越界/重叠返回 400）。
    const rawRecord = objectBody(raw);
    if (rawRecord.type === "table" || Array.isArray(rawRecord.rows) || Array.isArray(objectBody(rawRecord.data).rows)) {
      assertTableMerges(raw);
    }
    const fallbackBox = nextElementBox(slide.elements, deck.size);
    const element = normalizeElement(raw, slide.elements.length, {
      fallbackBox,
      usedIds: used,
      size: deck.size,
      animationOrder: nextOrder,
    });
    if (element.animation) {
      nextOrder = Math.min(MAX_ANIMATION_ORDER, Math.max(nextOrder, element.animation.order + 1));
    }
    slide.elements.push(element);
    added.push(element);
  }
  const { row: updated, revision } = commitDeck(db, row, deck, expected);
  return { elements: added, item: rowSummary(updated), deck, slideId, revision };
}

export interface UpdateElementResult {
  element: SlideElement;
  item: OfficeItemSummary;
  deck: DeckContent;
  slideId: string;
  revision: number;
}

/**
 * 表格合并单元格的严格校验（Batch 4）：PATCH / 新增表格元素时越界与重叠返回 400，
 * 而不是像读旧档那样宽松丢弃。`null` 表示清除合并。
 */
function assertTableMerges(rawElement: unknown): void {
  const raw = objectBody(rawElement);
  const data = objectBody(raw.data);
  const merges = raw.merges !== undefined ? raw.merges : data.merges;
  if (merges === undefined) return;
  const rowsRaw = raw.rows ?? data.rows ?? [];
  const rows = Array.isArray(rowsRaw) ? rowsRaw.slice(0, MAX_TABLE_ROWS) : [];
  const rowCount = rows.length;
  const colCount = Math.min(
    MAX_TABLE_COLS,
    rows.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 0),
  );
  const error = tableMergesError(merges, rowCount, colCount);
  if (error) throw new SlidesError(`表格合并单元格无效：${error}`, 400, "bad_merges");
}

function mergeElementPatch(existing: SlideElement, patch: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing, ...patch, id: existing.id, type: patch.type ?? existing.type };
  // text 是 paragraphs 的便捷写法：只传 text 时用它整体替换段落，而不是保留旧段落。
  if (typeof patch.text === "string" && patch.paragraphs === undefined) delete merged.paragraphs;
  // style 是嵌套对象：PATCH 局部字段时做浅合并，而不是整体丢掉其它字段。
  if (existing.type === "text" || existing.type === "table") {
    const currentStyle = existing.style && typeof existing.style === "object" ? existing.style : {};
    if (patch.style && typeof patch.style === "object") merged.style = { ...currentStyle, ...(patch.style as Record<string, unknown>) };
    else merged.style = currentStyle;
  }
  return merged;
}

/** 组内子元素在组合移动/缩放后的同步几何（保持绝对坐标）。 */
function syncGroupChildren(
  existing: GroupElement,
  next: GroupElement,
  size: DeckSize,
  index: number,
  usedIds: Set<string>,
): GroupElement {
  const sx = next.w / Math.max(16, existing.w);
  const sy = next.h / Math.max(16, existing.h);
  const dx = next.x - existing.x;
  const dy = next.y - existing.y;
  const moved = existing.children.map((child) =>
    transformElement(child, { sx, sy, dx, dy, originX: existing.x, originY: existing.y }),
  );
  const normalized = normalizeElement(
    { ...next, children: moved },
    index,
    { fallbackBox: { x: next.x, y: next.y, w: next.w, h: next.h }, usedIds, size },
  );
  return normalized as GroupElement;
}

/**
 * Batch 13：元素锁定守卫（元素 PATCH / 专用动画端点 / 删除元素共用）。
 * - `locked` 只接受布尔值（true 锁定 / false 解锁），其它类型 400 `bad_locked`；
 * - 已锁定元素只允许「仅改 locked」的 PATCH（解锁 / 重复加锁），其它内容修改返回
 *   403 `element_locked`；整稿 PATCH（编辑器自动保存链路）不经过该守卫，锁定不会
 *   让正常保存失败。
 */
function assertElementWritable(existing: SlideElement, patch: Record<string, unknown>): void {
  if (!("locked" in patch)) {
    if (existing.locked === true) {
      throw new SlidesError("元素已锁定（只读），无法修改；请先解锁（PATCH locked:false）", 403, "element_locked");
    }
    return;
  }
  if (typeof patch.locked !== "boolean") {
    throw new SlidesError("locked 需要布尔值（true 锁定 / false 解锁）", 400, "bad_locked");
  }
  if (existing.locked === true) {
    const otherKeys = Object.keys(patch).filter((key) => key !== "locked");
    if (otherKeys.length) {
      throw new SlidesError(
        `元素已锁定（只读），只能先解锁（PATCH locked:false）再修改其它字段：${otherKeys.join("、")}`,
        403,
        "element_locked",
      );
    }
  }
}

/** 动画输入的显式校验（PATCH / 专用端点）：非法给中文 400，null 表示清除。 */
function resolveAnimationInput(
  input: unknown,
  slide: Slide,
  existing: SlideElement,
): ElementAnimation | null {
  const existingAnimation = existing.animation;
  let candidate = input;
  if (existingAnimation && typeof candidate === "object" && candidate !== null && !Array.isArray(candidate)) {
    // 局部更新（只传 durationMs 等）时与已有动画合并，避免丢字段。
    candidate = { ...existingAnimation, ...(candidate as Record<string, unknown>) };
  }
  const validated = validateAnimation(candidate, nextAnimationOrder(slide.elements, existing.id));
  if (validated === undefined) {
    throw new SlidesError(
      "动画格式无效：type 需为 fade/slideIn/zoomIn/flyIn/pulse/grow/turn/color/exitFade/exitSlide/exitZoom，direction 需为 left/right/up/down，startMode 需为 after/with（之后/同时），durationMs 100–5000，delayMs 0–10000，order 0–200；传 null 清除动画",
      400,
      "bad_animation",
    );
  }
  return validated;
}

export function updateElement(
  db: OfficeDb,
  id: string,
  slideId: string,
  elementId: string,
  body: unknown,
  expected?: number,
): UpdateElementResult {
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  const { slide } = requireSlide(deck, slideId);
  const existing = requireElement(deck, slideId, elementId);
  const bodyRecord = objectBody(body);
  const patch = bodyRecord.patch && typeof bodyRecord.patch === "object" ? objectBody(bodyRecord.patch) : bodyRecord;
  // Batch 13：锁定元素拒绝内容修改（只允许 locked:false 解锁或 locked:true 重复加锁）。
  assertElementWritable(existing, patch);
  if (patch.animation !== undefined) {
    patch.animation = resolveAnimationInput(patch.animation, slide, existing);
  }
  // Batch 10：元素链接严格校验（null 表示清除；目标页必须真实存在）+ 数量上限。
  if (patch.link !== undefined) {
    const error = elementLinkError(patch.link, deck.slides);
    if (error) throw new SlidesError(`元素超链接无效：${error}`, 400, "bad_link");
    if (patch.link !== null && !existing.link) assertLinkBudget(deck, slide, 1, existing.id);
  }
  // Batch 4：表格合并单元格严格校验（越界/重叠 400 bad_merges；null 清除）。
  if (patch.merges !== undefined && (existing.type === "table" || patch.type === "table")) {
    assertTableMerges({
      type: "table",
      rows: patch.rows ?? (existing.type === "table" ? existing.rows : []),
      merges: patch.merges,
    });
  }
  const merged = mergeElementPatch(existing, patch);
  const usedBase = usedElementIds(slide, existing.id);
  const index = slide.elements.findIndex((item) => item.id === existing.id);
  let element = normalizeElement(merged, index, {
    fallbackBox: { x: existing.x, y: existing.y, w: existing.w, h: existing.h },
    usedIds: new Set(usedBase),
    size: deck.size,
    animationOrder: nextAnimationOrder(slide.elements, existing.id),
  });
  // 组合的几何被 PATCH 时，同步缩放/移动子元素（子元素是绝对坐标）。
  const geometryChanged = ["x", "y", "w", "h"].some((key) => patch[key] !== undefined);
  if (existing.type === "group" && element.type === "group" && geometryChanged && !Array.isArray(patch.children)) {
    element = syncGroupChildren(existing, element, deck.size, index, new Set(usedBase));
  }
  // normalizeElement 可能因为 id 规则重新生成 id；PATCH 必须保持原 id 稳定。
  element.id = existing.id;
  slide.elements = slide.elements.map((item) => (item.id === existing.id ? element : item));
  const { row: updated, revision } = commitDeck(db, row, deck, expected);
  return { element, item: rowSummary(updated), deck, slideId, revision };
}

export interface ElementAnimationResult extends UpdateElementResult {
  animation?: ElementAnimation;
}

/**
 * 设置元素入场动画（专用端点 / Agent 工具使用）。
 * `animation` 传 null 等价于清除；未传 order 时自动排到当前页最后（max+1）。
 */
export function setElementAnimation(
  db: OfficeDb,
  id: string,
  slideId: string,
  elementId: string,
  animation: unknown,
  expected?: number,
): ElementAnimationResult {
  const updated = updateElement(db, id, slideId, elementId, { animation }, expected);
  return { ...updated, animation: updated.element.animation };
}

/** 清除元素入场动画（本身没有动画时也是成功的幂等操作）。 */
export function clearElementAnimation(
  db: OfficeDb,
  id: string,
  slideId: string,
  elementId: string,
  expected?: number,
): ElementAnimationResult {
  return setElementAnimation(db, id, slideId, elementId, null, expected);
}

// 动画摘要导出给 HTTP/工具层复用（避免各处重复拼中文）。
export { animationSummary };

export function deleteElement(
  db: OfficeDb,
  id: string,
  slideId: string,
  elementId: string,
  expected?: number,
): DeckMutation & { slideId: string; elementId: string } {
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  const { slide } = requireSlide(deck, slideId);
  const target = requireElement(deck, slideId, elementId);
  // Batch 13：锁定元素不能通过元素删除端点删除（请先解锁；整页删除不受限）。
  if (target.locked === true) {
    throw new SlidesError("元素已锁定（只读），无法删除；请先解锁（PATCH locked:false）", 403, "element_locked");
  }
  // 删除组合会连同组内子元素一起删除（级联由嵌套结构天然保证）。
  // Batch 6：元素评论随元素删除级联清理（组合连同子元素 id 一起清）。
  const removedIds = [...collectElementIds([target])];
  slide.elements = slide.elements.filter((element) => element.id !== elementId);
  ensureSlideCommentSchema(db);
  const { row: updated, revision } = commitDeck(db, row, deck, expected, {}, () =>
    deleteCommentsForSlide(db, row.id, slideId, removedIds),
  );
  return { slideId, elementId, item: rowSummary(updated), deck, revision };
}

// ------------------------------------------------------------------ 组合操作

function requireElementIds(input: unknown): string[] {
  const rawIds = Array.isArray(input) ? input.map((item) => cleanText(item, 80)).filter(Boolean) : [];
  const ids = [...new Set(rawIds)];
  if (ids.length < 2) throw new SlidesError("组合至少需要选中 2 个元素", 400, "bad_group");
  if (ids.length !== rawIds.length) throw new SlidesError("elementIds 不能包含重复元素", 400, "bad_group");
  return ids;
}

export interface GroupMutation {
  group: GroupElement;
  item: OfficeItemSummary;
  deck: DeckContent;
  slideId: string;
  revision: number;
}

/** 把同一页上的多个顶层元素合并成一个组合（子元素保持绝对坐标，组合取包围盒）。 */
export function groupElements(db: OfficeDb, id: string, slideId: string, elementIds: unknown, expected?: number): GroupMutation {
  const ids = requireElementIds(elementIds);
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  const { slide } = requireSlide(deck, slideId);
  const selected: SlideElement[] = [];
  for (const elementId of ids) {
    const element = slide.elements.find((item) => item.id === elementId);
    if (!element) throw new SlidesError(`元素不存在：${elementId}`, 404, "not_found");
    selected.push(element);
  }
  const depth = Math.max(...selected.map(groupDepthOf));
  if (depth + 1 > MAX_GROUP_DEPTH) throw new SlidesError(`组合最多嵌套 ${MAX_GROUP_DEPTH} 层`, 400, "group_too_deep");
  const box = elementsBoundingBox(selected);
  if (!box) throw new SlidesError("选中的元素无法组合", 400, "bad_group");
  const children = [...selected].sort((a, b) => a.z - b.z);
  const firstIndex = Math.min(...selected.map((item) => slide.elements.indexOf(item)));
  const remaining = slide.elements.filter((item) => !ids.includes(item.id));
  const groupRaw: SlideElement = {
    id: uid("el"),
    type: "group",
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    rotation: 0,
    z: Math.min(...children.map((item) => item.z)),
    children,
  };
  const insertAt = Math.min(firstIndex, remaining.length);
  remaining.splice(insertAt, 0, groupRaw);
  slide.elements = normalizeElementList(remaining, deck.size, new Set());
  const group = slide.elements[insertAt];
  if (!group || group.type !== "group") throw new SlidesError("组合失败", 500, "group_failed");
  const { row: updated, revision } = commitDeck(db, row, deck, expected);
  return { group, item: rowSummary(updated), deck, slideId, revision };
}

export interface UngroupMutation {
  elements: SlideElement[];
  item: OfficeItemSummary;
  deck: DeckContent;
  slideId: string;
  revision: number;
}

/** 取消组合：把子元素按顺序提升回当前页顶层，z 依次排在原组合的位置。 */
export function ungroupElements(db: OfficeDb, id: string, slideId: string, groupId: unknown, expected?: number): UngroupMutation {
  const target = cleanText(groupId, 80);
  if (!target) throw new SlidesError("缺少 groupId", 400, "bad_group");
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  const { slide } = requireSlide(deck, slideId);
  const index = slide.elements.findIndex((item) => item.id === target);
  if (index < 0) throw new SlidesError("元素不存在", 404, "not_found");
  const group = slide.elements[index];
  if (group.type !== "group") throw new SlidesError("该元素不是组合，无法取消组合", 400, "not_group");
  const promoted = group.children.map((child, offset) => ({ ...child, z: group.z + offset }) as SlideElement);
  slide.elements = [...slide.elements.slice(0, index), ...promoted, ...slide.elements.slice(index + 1)];
  slide.elements = normalizeElementList(slide.elements, deck.size, new Set());
  const promotedIds = new Set(promoted.map((item) => item.id));
  const elements = slide.elements.filter((item) => promotedIds.has(item.id));
  const { row: updated, revision } = commitDeck(db, row, deck, expected);
  return { elements, item: rowSummary(updated), deck, slideId, revision };
}

// ------------------------------------------------------------------ 全稿操作

export interface ReplaceTextResult {
  replaced: number;
  item: OfficeItemSummary;
  deck: DeckContent;
  revision: number;
}

export function replaceText(
  db: OfficeDb,
  id: string,
  input: { find?: unknown; replace?: unknown; all?: unknown },
  expected?: number,
): ReplaceTextResult {
  const find = rawText(input.find, 200);
  if (!find) throw new SlidesError("查找内容不能为空", 400, "bad_find");
  const replace = typeof input.replace === "string" ? input.replace : "";
  const row = requireRow(db, id);
  const deck = rowDeck(row);
  const replaced = replaceDeckText(deck, find, replace);
  if (!replaced) {
    // 没有命中 = 内容没有变化，不递增 revision；但仍校验调用方给的 expected，
    // 避免基于过期快照做「以为改过了」的判断。
    const current = assertExpectedRevision(db, "office_slides", row.id, expected);
    return { replaced: 0, item: rowSummary({ ...row, revision: current }), deck, revision: current };
  }
  const { row: updated, revision } = commitDeck(db, row, deck, expected);
  return { replaced, item: rowSummary(updated), deck, revision };
}

// ------------------------------------------------------ 评论线程（Batch 6）

/**
 * 幻灯片 / 元素评论（Batch 6）：独立表 `office_slide_comments`（slides 模块内幂等
 * CREATE，见 `ensureSlideCommentSchema`），**不写 deck JSON、不推进 revision**。
 *
 * 线程语义：根评论（parent_id 为空）承载解决状态；回复只能挂在根评论上
 * （不支持多级回复），继承父评论的 slide_id / element_id；根评论 resolved 控制
 * 整个线程，回复不支持单独 resolve。删除根评论级联删除其回复；删除页 / 删除元素 /
 * 彻底删除演示 / 整稿保存移除页或元素时，服务端在同一事务里级联清理。
 */
export interface SlideComment {
  id: string;
  deckId: string;
  slideId: string;
  elementId?: string;
  author: string;
  body: string;
  parentId?: string;
  resolved: boolean;
  /**
   * Batch 13：评论图片附件（≤4 张、单张 ≤5MB 的本地图片，url 为 `/api/office/files/…`）。
   * 旧评论没有 attachments_json 照常工作（返回时无该字段）。
   */
  attachments?: CommentAttachment[];
  createdAt: string;
  updatedAt: string;
}

/** 评论线程：根评论 + 其直接回复（按时间升序）。 */
export interface SlideCommentThread extends SlideComment {
  replies: SlideComment[];
}

interface SlideCommentRow {
  id: string;
  deck_id: string;
  slide_id: string;
  element_id: string | null;
  author: string;
  body: string;
  parent_id: string | null;
  resolved: number;
  /** Batch 13：图片附件 JSON（旧表没有该列时为 undefined，由迁移补齐）。 */
  attachments_json: string | null;
  created_at: string;
  updated_at: string;
}

/** 同一连接只建表 / 迁移一次（与 docs 评论的惰性建表策略一致）。 */
const slideCommentSchemaReady = new WeakSet<object>();

/**
 * 幂等创建评论表 + `(deck_id, slide_id)` 索引；只在真正访问评论时调用。
 *
 * Batch 13：`attachments_json` 是后加的列——新库直接建含该列的表，旧库按
 * PRAGMA 检查后 `ALTER TABLE ADD COLUMN` 补齐（幂等；旧评论保持 NULL = 无附件）。
 */
export function ensureSlideCommentSchema(db: OfficeDb): void {
  const key = db as unknown as object;
  if (slideCommentSchemaReady.has(key)) return;
  db.exec(
    `CREATE TABLE IF NOT EXISTS office_slide_comments (
       id              TEXT PRIMARY KEY,
       deck_id         TEXT NOT NULL,
       slide_id        TEXT NOT NULL,
       element_id      TEXT,
       author          TEXT NOT NULL,
       body            TEXT NOT NULL,
       parent_id       TEXT,
       resolved        INTEGER NOT NULL DEFAULT 0,
       attachments_json TEXT,
       created_at      TEXT NOT NULL,
       updated_at      TEXT NOT NULL
     );
     CREATE INDEX IF NOT EXISTS office_slide_comments_deck ON office_slide_comments (deck_id, slide_id);`,
  );
  // 旧库（Batch 6 建表）没有 attachments_json：幂等补列，已有评论保持 NULL。
  const columns = db.all<{ name: string }>("PRAGMA table_info(office_slide_comments)");
  if (columns.length && !columns.some((column) => column.name === "attachments_json")) {
    db.exec("ALTER TABLE office_slide_comments ADD COLUMN attachments_json TEXT");
  }
  slideCommentSchemaReady.add(key);
}

function commentRowToDto(row: SlideCommentRow): SlideComment {
  // 旧评论 / 坏 JSON 逐条容错：读取时永不因附件数据损坏而抛错。
  const attachments = parseCommentAttachments(row.attachments_json);
  return {
    id: row.id,
    deckId: row.deck_id,
    slideId: row.slide_id,
    ...(row.element_id ? { elementId: row.element_id } : {}),
    author: row.author,
    body: row.body,
    ...(row.parent_id ? { parentId: row.parent_id } : {}),
    resolved: row.resolved === 1,
    ...(attachments ? { attachments } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getSlideCommentRow(db: OfficeDb, deckId: string, commentId: string): SlideCommentRow | undefined {
  return db.get<SlideCommentRow>(
    "SELECT * FROM office_slide_comments WHERE id = ? AND deck_id = ?",
    commentId,
    deckId,
  );
}

function slideCommentCount(db: OfficeDb, deckId: string): number {
  return db.count("office_slide_comments", "deck_id = ?", deckId);
}

/** 元素树里的全部 id（组合自身 + 所有子元素）；删除元素/校验评论目标用。 */
function collectElementIds(elements: SlideElement[], into: Set<string> = new Set<string>()): Set<string> {
  for (const element of elements) {
    into.add(element.id);
    if (element.type === "group") collectElementIds(element.children, into);
  }
  return into;
}

/** 删除某页评论：给了 elementIds 时只删这些元素的评论（组合子树），否则整页清空。 */
function deleteCommentsForSlide(db: OfficeDb, deckId: string, slideId: string, elementIds?: string[]): void {
  if (!elementIds) {
    db.run("DELETE FROM office_slide_comments WHERE deck_id = ? AND slide_id = ?", deckId, slideId);
    return;
  }
  for (const elementId of elementIds) {
    db.run(
      "DELETE FROM office_slide_comments WHERE deck_id = ? AND slide_id = ? AND element_id = ?",
      deckId,
      slideId,
      elementId,
    );
  }
  // 兜底：回复继承父评论的 element_id，正常会一起删掉；若父评论已被单独删除，
  // 这里清掉悬空回复，避免列表出现没有根评论的孤儿线程。
  db.run(
    `DELETE FROM office_slide_comments
       WHERE deck_id = ? AND parent_id IS NOT NULL
         AND parent_id NOT IN (SELECT id FROM office_slide_comments WHERE deck_id = ? AND parent_id IS NULL)`,
    deckId,
    deckId,
  );
}

/** 整稿保存后的孤儿评论清理（页或元素已不存在）；删根评论连带回复。 */
function pruneOrphanComments(db: OfficeDb, deckId: string, deck: DeckContent): void {
  if (!slideCommentCount(db, deckId)) return;
  const elementsBySlide = new Map<string, Set<string>>();
  for (const slide of deck.slides) elementsBySlide.set(slide.id, collectElementIds(slide.elements));
  const rows = db.all<SlideCommentRow>("SELECT * FROM office_slide_comments WHERE deck_id = ?", deckId);
  const orphanRoots: string[] = [];
  const orphanReplies: string[] = [];
  for (const row of rows) {
    const elementIds = elementsBySlide.get(row.slide_id);
    const orphan = !elementIds || (row.element_id ? !elementIds.has(row.element_id) : false);
    if (!orphan) continue;
    if (row.parent_id) orphanReplies.push(row.id);
    else orphanRoots.push(row.id);
  }
  for (const rootId of orphanRoots) {
    db.run("DELETE FROM office_slide_comments WHERE deck_id = ? AND parent_id = ?", deckId, rootId);
    db.run("DELETE FROM office_slide_comments WHERE id = ? AND deck_id = ?", rootId, deckId);
  }
  for (const replyId of orphanReplies) {
    db.run("DELETE FROM office_slide_comments WHERE id = ? AND deck_id = ?", replyId, deckId);
  }
}

export interface SlideCommentListOptions {
  /** 只看某一页的评论（页必须存在）。 */
  slideId?: unknown;
  /** true = 只看已解决线程，false = 只看未解决线程。 */
  resolved?: unknown;
}

export interface SlideCommentList {
  comments: SlideCommentThread[];
  /** 该演示（或该页，带过滤时）的评论总条数（含回复）。 */
  total: number;
  unresolvedRoots: number;
  replies: number;
}

/**
 * 按页顺序 + 时间列出评论线程：根评论按 deck 页序（同页按创建时间）排序，
 * 每个根评论带 `replies[]`。未知页的历史数据排在最后（不丢失）。
 */
export function listSlideComments(db: OfficeDb, deckId: string, options: SlideCommentListOptions = {}): SlideCommentList {
  const row = requireRow(db, deckId);
  ensureSlideCommentSchema(db);
  const deck = rowDeck(row);
  const slideFilter = cleanText(options.slideId, 64);
  if (slideFilter) requireSlide(deck, slideFilter);
  const resolvedFilter = optionalBool(options.resolved);
  const slideOrder = new Map(deck.slides.map((slide, index) => [slide.id, index]));
  const rows = db
    .all<SlideCommentRow>(
      "SELECT * FROM office_slide_comments WHERE deck_id = ? ORDER BY created_at ASC, id ASC",
      deckId,
    )
    .filter((commentRow) => !slideFilter || commentRow.slide_id === slideFilter);
  const roots = new Map<string, SlideCommentThread>();
  const repliesByParent = new Map<string, SlideComment[]>();
  for (const commentRow of rows) {
    if (!commentRow.parent_id) continue;
    const list = repliesByParent.get(commentRow.parent_id) ?? [];
    list.push(commentRowToDto(commentRow));
    repliesByParent.set(commentRow.parent_id, list);
  }
  for (const commentRow of rows) {
    if (commentRow.parent_id) continue;
    const thread: SlideCommentThread = { ...commentRowToDto(commentRow), replies: repliesByParent.get(commentRow.id) ?? [] };
    if (resolvedFilter !== undefined && thread.resolved !== resolvedFilter) continue;
    roots.set(commentRow.id, thread);
  }
  const comments = [...roots.values()].sort((a, b) => {
    const orderA = slideOrder.get(a.slideId) ?? Number.MAX_SAFE_INTEGER;
    const orderB = slideOrder.get(b.slideId) ?? Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const replyTotal = comments.reduce((sum, thread) => sum + thread.replies.length, 0);
  return {
    comments,
    total: rows.length,
    unresolvedRoots: comments.filter((thread) => !thread.resolved).length,
    replies: replyTotal,
  };
}

export interface SlideCommentInput {
  slideId?: unknown;
  elementId?: unknown;
  body?: unknown;
  parentId?: unknown;
  author?: unknown;
  /** Batch 13：图片附件 `{url,mime,size,name}` 或纯 URL 字符串数组（≤4；data URL 会落盘）。 */
  attachments?: unknown;
}

export interface SlideCommentMutation {
  comment: SlideComment;
  /** 所在线程 id：新根评论为自身，回复为父评论 id。 */
  threadId: string;
}

/** 附件规范化只需要读取用户 files 目录（有 store 时按磁盘真实文件校验）。 */
type AttachmentStore = Pick<Store, "defaultFilesDir">;

function attachmentFail(index: number, error: string): SlidesError {
  return new SlidesError(`第 ${index + 1} 个图片附件${error}`, 400, "bad_comment_attachment");
}

function attachmentSizeLabel(): string {
  return `${Math.round(MAX_COMMENT_ATTACHMENT_SIZE / 1024 / 1024)}MB`;
}

/**
 * 规范化评论图片附件（Batch 13：创建评论与回复都支持）：
 *   - 入参必须是数组且 ≤{@link MAX_COMMENT_ATTACHMENTS} 个，否则 400 `bad_comment_attachment`；
 *   - 元素既可以是 `{url, mime, size, name}` 对象，也可以是纯 URL 字符串（Agent 工具）；
 *   - URL 只接受 `/api/office/files/<name>.<ext>` 本地图片地址，或 `data:image/…;base64,…`
 *     （有 store 时先解码落盘复用图片上传校验，再规范化成本地 URL）；
 *   - 有 store 时按磁盘真实文件读取 MIME / 大小 / 存在性，避免只信任客户端声明；
 *   - 单个 >5MB、非 png/jpeg/webp/gif、非法 URL 都返回 400 `bad_comment_attachment`。
 *
 * 无 store（直接调用服务层 / 单元测试）时退化为按声明字段校验。
 */
export function normalizeSlideCommentAttachments(store: AttachmentStore | undefined, raw: unknown): CommentAttachment[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new SlidesError("attachments 必须是图片附件数组", 400, "bad_comment_attachment");
  if (raw.length > MAX_COMMENT_ATTACHMENTS) {
    throw new SlidesError(
      `单条评论最多 ${MAX_COMMENT_ATTACHMENTS} 个图片附件（当前 ${raw.length} 个）`,
      400,
      "bad_comment_attachment",
    );
  }
  const attachments: CommentAttachment[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    const record =
      item && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : undefined;
    const urlInput = typeof item === "string" ? item : record?.url;
    const dataInfo = parseCommentAttachmentDataUrl(urlInput);
    if (dataInfo) {
      if (!store) {
        throw attachmentFail(index, "是 data URL，但当前调用没有文件存储，无法落盘；请先上传图片再传本地 URL");
      }
      if (dataInfo.size > MAX_COMMENT_ATTACHMENT_SIZE) throw attachmentFail(index, `超过 ${attachmentSizeLabel()} 上限`);
      const saved = saveImageUpload(store, { dataUrl: dataInfo.dataUrl, name: record?.name });
      if (!saved.ok) throw attachmentFail(index, `保存失败：${saved.error}`);
      if (saved.size > MAX_COMMENT_ATTACHMENT_SIZE) throw attachmentFail(index, `超过 ${attachmentSizeLabel()} 上限`);
      const normalized = sanitizeCommentAttachment({ url: saved.url, mime: saved.mime, size: saved.size, name: record?.name });
      if (!normalized) throw attachmentFail(index, "规范化失败（只支持 png / jpeg / webp / gif）");
      attachments.push(normalized);
      continue;
    }
    const url = sanitizeCommentAttachmentUrl(urlInput);
    if (!url) {
      throw attachmentFail(index, "的 url 必须是 /api/office/files/… 本地图片地址或图片 data URL");
    }
    if (store) {
      const name = uploadNameFromUrl(url);
      if (!name) throw attachmentFail(index, "的 url 不是本应用上传地址");
      const read = readImageUpload(store, name);
      if (!read.ok) throw attachmentFail(index, `读取失败：${read.error}`);
      if (!(COMMENT_ATTACHMENT_MIMES as readonly string[]).includes(read.mime)) {
        throw attachmentFail(index, `类型 ${read.mime} 不受支持（仅 png / jpeg / webp / gif）`);
      }
      if (read.size > MAX_COMMENT_ATTACHMENT_SIZE) throw attachmentFail(index, `超过 ${attachmentSizeLabel()} 上限`);
      const normalized = sanitizeCommentAttachment({
        url,
        mime: read.mime,
        size: read.size,
        name: record?.name ?? sanitizeAttachmentName(read.name),
      });
      if (!normalized) throw attachmentFail(index, "规范化失败（MIME 与扩展名不一致或大小非法）");
      attachments.push(normalized);
      continue;
    }
    const declaredMime = typeof record?.mime === "string" ? record.mime : commentAttachmentMimeFromUrl(url);
    const declaredSize = Number(record?.size);
    if (Number.isFinite(declaredSize) && declaredSize > MAX_COMMENT_ATTACHMENT_SIZE) {
      throw attachmentFail(index, `超过 ${attachmentSizeLabel()} 上限`);
    }
    const normalized = sanitizeCommentAttachment({
      url,
      mime: declaredMime,
      size: record?.size,
      name: record?.name,
    });
    if (!normalized) {
      throw attachmentFail(
        index,
        `格式无效：需要 png/jpeg/webp/gif 的 MIME 与 1–${attachmentSizeLabel()} 的 size（url 用本地上传地址）`,
      );
    }
    attachments.push(normalized);
  }
  return attachments;
}

/**
 * 发表评论 / 回复。回复（传 parentId）自动继承父评论的页与元素，只能回复根评论；
 * 正文 ≤4000 字、单份演示 ≤300 条（含回复），超出返回 400。
 *
 * Batch 13：创建与回复都可带图片附件（`attachments`，≤4 张、单张 ≤5MB；
 * 有 store（HTTP / Agent 工具）时按真实文件校验，data URL 会先落盘）。
 */
export function addSlideComment(
  db: OfficeDb,
  deckId: string,
  input: SlideCommentInput,
  store?: AttachmentStore,
): SlideCommentMutation {
  const row = requireRow(db, deckId);
  ensureSlideCommentSchema(db);
  const deck = rowDeck(row);
  const raw = rawText(input.body, MAX_COMMENT_BODY + 1);
  const body = raw.trim();
  if (!body) throw new SlidesError("评论内容不能为空", 400, "bad_comment");
  if (body.length > MAX_COMMENT_BODY) {
    throw new SlidesError(`评论内容不能超过 ${MAX_COMMENT_BODY} 字`, 400, "bad_comment");
  }
  // Batch 13：图片附件（创建与回复都支持；PATCH 不改附件）。
  const attachments = normalizeSlideCommentAttachments(store, input.attachments);
  const parentId = cleanText(input.parentId, 80);
  const explicitSlideId = cleanText(input.slideId, 64);
  const explicitElementId = cleanText(input.elementId, 80);
  let slideId: string;
  let elementId: string | undefined;
  if (parentId) {
    const parent = getSlideCommentRow(db, deckId, parentId);
    if (!parent) throw new SlidesError("父评论不存在", 404, "comment_not_found");
    if (parent.parent_id) throw new SlidesError("只支持回复根评论，不支持多级回复", 400, "bad_comment");
    if (explicitSlideId && explicitSlideId !== parent.slide_id) {
      throw new SlidesError("回复必须与父评论位于同一页", 400, "bad_comment");
    }
    if (explicitElementId && explicitElementId !== (parent.element_id ?? "")) {
      throw new SlidesError("回复必须与父评论关联同一元素", 400, "bad_comment");
    }
    slideId = parent.slide_id;
    elementId = parent.element_id ?? undefined;
  } else {
    if (!explicitSlideId) throw new SlidesError("缺少 slideId（评论所在的页）", 400, "bad_slide");
    const { slide } = requireSlide(deck, explicitSlideId);
    slideId = explicitSlideId;
    if (explicitElementId) {
      if (!collectElementIds(slide.elements).has(explicitElementId)) {
        throw new SlidesError("评论关联的元素不存在", 400, "element_not_found");
      }
      elementId = explicitElementId;
    }
  }
  if (slideCommentCount(db, deckId) >= MAX_COMMENTS_PER_DECK) {
    throw new SlidesError(`单份演示最多 ${MAX_COMMENTS_PER_DECK} 条评论，请先删除旧评论`, 400, "too_many_comments");
  }
  const author = cleanText(input.author, MAX_COMMENT_AUTHOR) || "我";
  const now = nowIso();
  const id = uid("scmt");
  db.run(
    "INSERT INTO office_slide_comments (id, deck_id, slide_id, element_id, author, body, parent_id, resolved, attachments_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)",
    id,
    deckId,
    slideId,
    elementId ?? null,
    author,
    body,
    parentId || null,
    attachments.length ? JSON.stringify(attachments) : null,
    now,
    now,
  );
  const created = getSlideCommentRow(db, deckId, id)!;
  return { comment: commentRowToDto(created), threadId: parentId || id };
}

export interface SlideCommentUpdateInput {
  resolved?: unknown;
}

/** 解决 / 重新打开线程：只有根评论可以改 resolved（回复返回 400）。 */
export function updateSlideComment(
  db: OfficeDb,
  deckId: string,
  commentId: string,
  input: SlideCommentUpdateInput,
): { comment: SlideComment } {
  requireRow(db, deckId);
  ensureSlideCommentSchema(db);
  const existing = getSlideCommentRow(db, deckId, commentId);
  if (!existing) throw new SlidesError("评论不存在", 404, "comment_not_found");
  if (existing.parent_id && input.resolved !== undefined) {
    throw new SlidesError("回复不支持单独标记解决，请解决根评论", 400, "bad_comment");
  }
  const rawResolved = input.resolved;
  const resolved =
    typeof rawResolved === "boolean"
      ? rawResolved
      : rawResolved === 1 || rawResolved === "1" || rawResolved === "true"
        ? true
        : rawResolved === 0 || rawResolved === "0" || rawResolved === "false"
          ? false
          : undefined;
  if (resolved === undefined) {
    throw new SlidesError(
      "缺少 resolved：传 true 标记已解决、false 重新打开（回复不能单独解决，请解决根评论）",
      400,
      "bad_comment",
    );
  }
  db.run(
    "UPDATE office_slide_comments SET resolved = ?, updated_at = ? WHERE id = ? AND deck_id = ?",
    resolved ? 1 : 0,
    nowIso(),
    commentId,
    deckId,
  );
  const updated = getSlideCommentRow(db, deckId, commentId)!;
  return { comment: commentRowToDto(updated) };
}

/** 删除评论：删根评论级联删除其回复；删除回复只影响自己。 */
export function deleteSlideComment(
  db: OfficeDb,
  deckId: string,
  commentId: string,
): { deleted: true; repliesDeleted: number; wasRoot: boolean } {
  requireRow(db, deckId);
  ensureSlideCommentSchema(db);
  const existing = getSlideCommentRow(db, deckId, commentId);
  if (!existing) throw new SlidesError("评论不存在", 404, "comment_not_found");
  const wasRoot = !existing.parent_id;
  let repliesDeleted = 0;
  if (wasRoot) {
    repliesDeleted = db.count("office_slide_comments", "deck_id = ? AND parent_id = ?", deckId, commentId);
    db.run("DELETE FROM office_slide_comments WHERE deck_id = ? AND parent_id = ?", deckId, commentId);
  }
  db.run("DELETE FROM office_slide_comments WHERE id = ? AND deck_id = ?", commentId, deckId);
  return { deleted: true, repliesDeleted, wasRoot };
}

export function exportDeck(db: OfficeDb, id: string): DeckDetail {
  return getDeckDetail(db, id);
}

// ------------------------------------------------------------ 搜索 / 统计

export function searchDecks(db: OfficeDb, query: string, limit: number): Array<OfficeItemSummary & { snippet?: string }> {
  const rows = db.all<DeckRow>(
    `SELECT ${ROW_COLUMNS} FROM office_slides WHERE trashed = 0 AND (title LIKE ? OR text_content LIKE ?) ORDER BY updated_at DESC LIMIT ?`,
    `%${query}%`,
    `%${query}%`,
    Math.max(1, Math.min(limit, 50)),
  );
  return rows
    .filter((row) => textMatches(row.title, query) || textMatches(row.text_content, query))
    .map((row) => ({
      ...rowSummary(row),
      snippet: snippetForDeck(row, query),
    }));
}

function snippetForDeck(row: DeckRow, query: string): string | undefined {
  const text = `${row.title}\n${row.text_content}`.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  const index = text.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0) return text.slice(0, 120);
  const start = Math.max(0, index - 60);
  const end = Math.min(text.length, index + query.length + 60);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

export function deckStats(db: OfficeDb): OfficeAppStats {
  const rows = db.all<DeckRow>(
    `SELECT ${ROW_COLUMNS} FROM office_slides WHERE trashed = 0 ORDER BY starred DESC, updated_at DESC LIMIT 6`,
  );
  return {
    total: db.count("office_slides", "trashed = 0"),
    starred: db.count("office_slides", "trashed = 0 AND starred = 1"),
    trashed: db.count("office_slides", "trashed = 1"),
    recent: rows.map(rowSummary),
  };
}

// ------------------------------------------------------------ 供 UI/Agent 使用

export function slideTemplates() {
  return SLIDE_TEMPLATES;
}

export function themes(): DeckTheme[] {
  return BUILTIN_THEMES.map((item) => ({ ...item }));
}

export function layoutCatalog(): Array<{ id: string; label: string }> {
  return (Object.entries(LAYOUT_LABELS) as Array<[string, string]>).map(([id, label]) => ({ id, label }));
}

export { rowSummary as summarizeDeckRow, rowDeck as parseDeckRow };
export type { DeckRow };
