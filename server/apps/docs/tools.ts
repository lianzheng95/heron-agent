/**
 * 在线文档 Agent 工具（插件 `office_docs`，契约见 docs/office-suite/API.md §1.3）。
 *
 * 24 个 docs_* 工具覆盖：列表 / 搜索 / 创建 / 读取 / 元信息 / 正文替换 / 块级
 * 增删改移复制 / 全文替换 / 评论 / 版本 / 导出 / 复制 / 回收站 / 彻底删除 / 统计。
 * 返回给模型的是「人话 + 关键 id」；写操作返回更新后的标题、块数、字数与
 * 版本状态，便于模型继续下一步而不用重复读全文。
 *
 * 注意：这些 spec 会进入每次聊天/worker 的 prompt，因此描述保持短小精悍
 * （工具 description 写「何时用 + 返回什么」，参数字段只在必要处写短说明）。
 */
import { officeDb } from "../db.js";
import type { OfficeDb } from "../db.js";
import type { PluginToolContext, PluginToolDef, ToolExecutionResult } from "../../plugins/types.js";
import { RevisionConflictError } from "../revision.js";
import { BLOCK_TYPES, commentRichTextToPlainText, effectivePageSetup, extractOutline, extractToc, hasImageCrop, imageCommentAnchorLabel, imageCropLabel, imageMaskLabel, pageSetupLabel, parseCommentRichText, quoteContainerLabel, resolveDocPage, tocConfigOf } from "./model.js";
import type { DocBlock, DocContent } from "./model.js";
import {
  addComment,
  compareVersions,
  createDoc,
  deleteComment,
  deleteDoc,
  deleteDocBlock,
  duplicateDoc,
  duplicateDocBlock,
  exportView,
  getDoc,
  getDocStats,
  importDocx,
  insertDocBlocks,
  listComments,
  listDocs,
  listSubpages,
  listVersions,
  moveDocBlock,
  replaceDocText,
  restoreDoc,
  restoreVersion,
  trashDoc,
  updateComment,
  updateDoc,
  updateDocBlock,
  type DocsItem,
  type ServiceFail,
} from "./service.js";
import { contentToMarkdown } from "./markdown.js";
import { diffTextOf } from "./diff.js";
import { runDocsTranslate } from "./translate.js";
import { exportDoc, formatFileSize as formatSize, pageSetupExportNotice } from "./export.js";
import { saveImageUpload, saveImageUploadFromPath } from "./uploads.js";
import { cleanText, intValue } from "../util.js";

// --------------------------------------------------------------- shared schema

const SPAN_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    text: { type: "string" },
    bold: { type: "boolean" },
    italic: { type: "boolean" },
    underline: { type: "boolean" },
    strike: { type: "boolean" },
    code: { type: "boolean" },
    highlight: { type: "boolean" },
    link: { type: "string" },
    equation: { type: "string" },
    mention: { type: "object" },
    footnote: { type: "object", description: "脚注：{id,text}" },
    reminder: { type: "object", description: "提醒：{at,text,done}" },
  },
};

const BLOCK_SCHEMA: Record<string, unknown> = {
  type: "object",
  description: "文档块",
  required: ["type"],
  properties: {
    type: { type: "string", enum: [...BLOCK_TYPES] },
    spans: { type: "array", items: SPAN_SCHEMA },
    level: { type: "number", description: "标题层级 1-6（仅 heading）" },
    checked: { type: "boolean" },
    text: { type: "string" },
    language: { type: "string" },
    src: { type: "string" },
    url: { type: "string" },
    name: { type: "string" },
    mime: { type: "string" },
    size: { type: "number" },
    kind: { type: "string", enum: ["video", "web"] },
    latex: { type: "string" },
    caption: { type: "string" },
    align: { type: "string", enum: ["left", "center", "right"] },
    width: { type: "number" },
    crop: { type: "object" },
    mask: { type: "string", enum: ["rect", "rounded", "circle"] },
    rows: { type: "array", items: { type: "array", items: { type: "string" } } },
    merges: { type: "array", items: { type: "string" } },
    headerColumn: { type: "boolean" },
    colWidths: { type: "array", items: { type: "number" } },
    cellStyles: { type: "object" },
    widthRatios: { type: "array", items: { type: "number" } },
    /** Batch 9：子页面列表块的显示层级 / 空态隐藏（仅 subpage_list 块有效）。 */
    showDepth: { type: "number", description: "子页面显示层级：1 或 2" },
    hideEmpty: { type: "boolean", description: "没有子页面时隐藏列表块" },
    /** Batch 10：目录块的显示设置（仅 table_of_contents 块有效）。 */
    levels: { type: "array", items: { type: "number" }, description: "目录层级：1-6 子集" },
    hiddenHeadings: { type: "array", items: { type: "string" }, description: "按标题文本隐藏目录项" },
    showPageNumbers: { type: "boolean", description: "目录显示页码（HTML/打印）" },
    style: {
      type: "string",
      enum: ["bullet", "numbered", "plain", "default", "note", "warning", "tip"],
      description: "目录 / 引用容器样式",
    },
    children: {
      type: "array",
      items: { type: "object" },
      description: "子块（折叠块 / 引用容器：段落/列表/待办/代码）",
    },
    columns: { type: "array" },
  },
};

const BLOCK_ARRAY_PARAM = { type: "array", items: BLOCK_SCHEMA };
const MARKDOWN_PARAM = { type: "string" };
const DOC_ID_PARAM = { type: "string" };
const BLOCK_ID_PARAM = { type: "string" };
const RECORD_VERSION_PARAM = { type: "boolean" };
/**
 * Optional optimistic-concurrency guard for write tools: pass the revision the
 * Agent read before editing; a stale value is rejected instead of overwriting
 * content that another window / the human changed in the meantime.
 */
const EXPECTED_REVISION_PARAM = { type: "number", description: "可选：期望版本，防止覆盖" };
/** Batch 4：锁定文档（只读）的内容写工具可用它显式解锁后继续写入。 */
const FORCE_UNLOCK_PARAM = { type: "boolean", description: "可选：解锁后写入" };
/**
 * Batch 6：图片区域评论锚点 `{blockId, rect:{x, y, w, h}}` —— rect 四值都是相对
 * 图片显示区域的 0–1 比例（x/y 左上角，w/h 宽高；w/h ≥0.02，越界收敛）。
 */
const IMAGE_COMMENT_ANCHOR_PARAM = {
  type: "object",
  description: "图片区域锚点（可选）",
  properties: {
    blockId: { type: "string", description: "图片块 id" },
    rect: {
      type: "object",
      properties: {
        x: { type: "number" },
        y: { type: "number" },
        w: { type: "number" },
        h: { type: "number" },
      },
      required: ["x", "y", "w", "h"],
    },
  },
  required: ["blockId", "rect"],
};
/**
 * Batch 8：评论图片附件参数 —— 图片 URL 数组（≤4 张，单张 ≤5MB，仅 png/jpeg/webp/gif）。
 * URL 用 `/api/office/files/<name>.<ext>`（编辑器 / docs_upload_image 上传后的地址），
 * 也接受图片 data URL（服务层会落盘规范化）。
 */
const COMMENT_ATTACHMENTS_PARAM = {
  type: "array",
  description: "可选：图片 URL 数组（≤4）",
  items: { type: "string" },
};

// ------------------------------------------------------------------- helpers

function text(body: string, isError = false): ToolExecutionResult {
  return { content: [{ type: "text", text: body }], isError };
}

function failure(error: string): ToolExecutionResult {
  return text(`操作失败：${error}`, true);
}

function failResult(result: ServiceFail): ToolExecutionResult {
  return failure(result.error);
}

/**
 * 写工具的统一守卫：带 `expectedRevision` 的写操作在版本过期时返回中文
 * `isError`（含「已在别处更新」与当前版本），而不是把 409 抛给网关；
 * 其它异常仍按原样冒泡。
 */
function guardWriteTool(execute: NonNullable<PluginToolDef["execute"]>): NonNullable<PluginToolDef["execute"]> {
  return async (context, args) => {
    try {
      return await execute(context, args);
    } catch (error) {
      if (error instanceof RevisionConflictError) return failure(error.message);
      throw error;
    }
  };
}

function dbOf(context: PluginToolContext): OfficeDb {
  return officeDb(context.store);
}

function formatDate(iso: string | undefined): string {
  if (!iso) return "未知";
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return iso;
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function previewText(value: string, max = 60): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function spanText(block: DocBlock): string {
  return (block.spans ?? [])
    .map((span) => {
      if (span.equation) return `$${span.equation}$`;
      if (span.footnote) return `[脚注]`;
      if (span.reminder) return `⏰${span.reminder.at}`;
      if (span.mention) return span.mention.kind === "doc" ? `@${span.mention.title}` : `@${span.mention.name}`;
      return span.text;
    })
    .join("");
}

const TYPE_LABELS: Record<string, string> = {
  paragraph: "正文",
  heading: "标题",
  bulleted_list: "无序列表",
  numbered_list: "有序列表",
  todo: "待办",
  quote: "引用",
  callout: "高亮块",
  code: "代码块",
  divider: "分割线",
  image: "图片",
  file: "附件",
  embed: "内嵌",
  table: "表格",
  toggle: "折叠块",
  bookmark: "书签",
  table_of_contents: "目录",
  columns: "分栏",
  equation: "公式",
  subpage_list: "子页面列表",
  quote_container: "引用容器",
};

/** 把块树描述成带 id 的紧凑列表，模型可据此直接调用块级工具。 */
function describeBlocks(content: DocContent): string {
  const lines: string[] = [];
  const tocCount = extractToc(content).length;
  let displayIndex = 0;
  const walk = (blocks: DocBlock[], depth: number) => {
    for (const block of blocks) {
      displayIndex += 1;
      const prefix = "  ".repeat(depth);
      const label = TYPE_LABELS[block.type] ?? block.type;
      let detail = spanText(block);
      if (block.type === "heading") detail = `H${block.level ?? 1} ${detail}`;
      if (block.type === "todo") detail = `${block.checked ? "[x]" : "[ ]"} ${detail}`;
      if (block.type === "code") detail = `${block.language ?? "text"} · ${previewText(block.text ?? "", 80)}`;
      if (block.type === "equation") detail = `LaTeX：${previewText(block.latex ?? "", 120)}`;
      if (block.type === "image") {
        const crop = hasImageCrop(block.crop) ? `裁剪：${imageCropLabel(block.crop)} ` : "";
        const mask = block.mask && block.mask !== "rect" ? `蒙版：${imageMaskLabel(block.mask)} ` : "";
        detail = `${block.alt ?? ""} ${block.caption ? `说明：${block.caption} ` : ""}${block.width ? `${block.width}% ` : ""}${block.align ?? ""} ${crop}${mask}${block.src ?? ""}`;
      }
      if (block.type === "file") detail = `${block.name ?? ""} ${block.mime ?? ""} ${formatSize(block.size)} ${block.url ?? ""}`;
      if (block.type === "embed") detail = `${block.kind === "video" ? "视频" : "网页"} ${block.title ?? ""} ${block.url ?? ""}`;
      if (block.type === "table") detail = `表格 ${block.rows?.length ?? 0} 行 × ${block.rows?.[0]?.length ?? 0} 列${block.headerColumn ? "（首列表头）" : ""}`;
      if (block.type === "bookmark") detail = `${block.title ?? ""} ${block.url ?? ""}`;
      if (block.type === "toggle") detail = `折叠：${previewText(detail, 40)}`;
      if (block.type === "table_of_contents") {
        const config = tocConfigOf(block);
        const extras = [
          `层级 ${config.levels.join("/")}`,
          config.hiddenHeadings.length ? `隐藏 ${config.hiddenHeadings.length} 项` : "",
          config.showPageNumbers ? "显示页码" : "",
          config.style !== "bullet" ? `样式 ${config.style}` : "",
        ].filter(Boolean);
        detail = `按 heading 自动生成（当前 ${tocCount} 项；${extras.join("，")}）`;
      }
      if (block.type === "subpage_list") {
        const depth = block.showDepth === 2 ? "显示 2 层" : "显示直接子页面";
        detail = `按 parentId 实时生成当前文档的子页面列表（${depth}${block.hideEmpty ? "，空态隐藏" : ""}）`;
      }
      if (block.type === "columns") detail = `${block.columns?.length ?? 0} 栏${block.widthRatios?.length ? `（比例 ${block.widthRatios.join(":")}）` : ""}（栏内块见下方缩进）`;
      if (block.type === "quote_container") {
        detail = `${quoteContainerLabel(block)}${block.expanded === false ? "（已折叠）" : ""}（子块见下方缩进）`;
      }
      lines.push(`${prefix}${displayIndex}. [${block.id}] ${label}：${previewText(detail, 120)}`);
      if (block.children?.length) walk(block.children, depth + 1);
      if (block.columns?.length) {
        block.columns.forEach((column, columnIndex) => {
          lines.push(`${prefix}  第 ${columnIndex + 1} 栏：`);
          walk(column, depth + 2);
        });
      }
    }
  };
  walk(content.blocks, 0);
  return lines.length ? lines.join("\n") : "（空文档）";
}

function docSummary(item: DocsItem): string {
  return `《${item.title}》（id：${item.id}，${item.blockCount} 块，${item.words} 字，版本 ${item.revision}，更新于 ${formatDate(item.updatedAt)}）`;
}

function listLine(item: DocsItem, index: number): string {
  const starred = item.starred ? " ⭐" : "";
  const preview = item.preview ? ` · ${previewText(item.preview, 50)}` : "";
  return `${index + 1}. 《${item.title}》${starred}（id：${item.id}，${item.words} 字，版本 ${item.revision}，更新于 ${formatDate(item.updatedAt)}）${preview}`;
}

// --------------------------------------------------------------------- tools

export function buildDocsTools(): PluginToolDef[] {
  const tools: PluginToolDef[] = [
    {
      name: "docs_list",
      label: "列出文档",
      description: "列出文档，可按回收站/文件夹/收藏/关键词过滤。返回 id、标题、字数、更新时间。",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          trashed: { type: "boolean" },
          folderId: { type: "string" },
          starred: { type: "boolean" },
          query: { type: "string" },
          limit: { type: "number" },
        },
      },
      execute(context, args) {
        const items = listDocs(dbOf(context), {
          trashed: args.trashed === true,
          folderId: cleanText(args.folderId, 80) || undefined,
          starred: args.starred === true,
          query: cleanText(args.query, 200) || undefined,
          limit: intValue(args.limit, 30, 1, 100),
        });
        const view = args.trashed === true ? "回收站" : "文档";
        if (!items.length) {
          return text(args.trashed === true ? "回收站里没有文档。" : "还没有在线文档，可以用 docs_create 新建一篇。");
        }
        return text(`共找到 ${items.length} 篇${view}：\n${items.map((item, index) => listLine(item, index)).join("\n")}`);
      },
    },
    {
      name: "docs_search",
      label: "搜索文档",
      description: "搜索文档标题与正文，返回 id、标题、片段；跨应用搜索用 office_search。",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          limit: { type: "number" },
        },
        required: ["query"],
      },
      execute(context, args) {
        const query = cleanText(args.query, 200);
        if (!query) return failure("缺少 query");
        const items = listDocs(dbOf(context), { query, limit: intValue(args.limit, 20, 1, 50) });
        if (!items.length) return text(`没有找到与「${query}」匹配的文档。`);
        const lines = items.map(
          (item, index) => `${listLine(item, index)}${item.preview ? `\n   片段：${previewText(item.preview, 100)}` : ""}`,
        );
        return text(`找到 ${items.length} 篇与「${query}」相关的文档：\n${lines.join("\n")}`);
      },
    },
    {
      name: "docs_create",
      label: "新建文档",
      description: "新建文档，可用 markdown 或 blocks 写内容。返回 id、块数、字数。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          icon: { type: "string" },
          folderId: { type: "string" },
          parentId: { type: "string", description: "父页面 id（子页面）" },
          markdown: MARKDOWN_PARAM,
          blocks: BLOCK_ARRAY_PARAM,
        },
      },
      execute(context, args) {
        const result = createDoc(dbOf(context), {
          title: args.title,
          icon: args.icon,
          folderId: args.folderId,
          parentId: args.parentId,
          markdown: args.markdown,
          blocks: args.blocks,
        });
        if (!result.ok) return failResult(result);
        const warning = result.warnings.length ? `\n注意：${result.warnings.join("；")}` : "";
        const parent = result.item.parentId ? `父页面：${result.item.parentId}，` : "";
        return text(
          `已创建文档《${result.item.title}》（id：${result.item.id}，${parent}${result.item.blockCount} 块，${result.item.words} 字）。${warning}`,
        );
      },
    },
    {
      name: "docs_read",
      label: "读取文档",
      description:
        "读取文档；默认返回带块 id 的块列表（标题 H1-H6），format=markdown 取全文。写前先读。",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          format: { type: "string", enum: ["text", "markdown", "json"] },
          blockLimit: { type: "number" },
        },
        required: ["docId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const result = getDoc(dbOf(context), docId);
        if (!result.ok) return failResult(result);
        const { item, content } = result;
        const page = resolveDocPage(content.page);
        // Batch 15：页眉 / 页脚 / 页码以 pageSetup 为准（旧文档回退 page.header/footer）。
        const setup = effectivePageSetup(content);
        const pageExtras = setup.headerText || setup.footerText || !setup.showPageNumbers
          ? `；${pageSetupLabel(setup)}`
          : "";
        const header = [
          `《${item.title}》（id：${item.id}）`,
          `图标：${item.icon ?? "无"}；字数：${item.words}；块数：${item.blockCount}；版本：${item.revision}；评论：${item.commentCount ?? 0} 条；版本历史：${item.versionCount ?? 0} 个；更新于 ${formatDate(item.updatedAt)}；${item.trashed ? "状态：在回收站" : "状态：正常"}；页面：${page.size} ${page.orientation === "landscape" ? "横向" : "纵向"} ${page.margin}${pageExtras}${item.parentId ? `；父页面：${item.parentId}` : "；根页面"}${typeof item.treeOrder === "number" ? `；同级排序：${item.treeOrder}` : ""}${item.locked ? "；状态：已锁定（只读，正文写需先解锁）" : ""}`,
        ].join("\n");
        const format = args.format === "markdown" || args.format === "json" ? args.format : "text";
        if (format === "json") {
          const payload = JSON.stringify({ item, content }, null, 2);
          return text(`${header}\n\n${payload.length > 120_000 ? `${payload.slice(0, 120_000)}\n…（内容过长已截断）` : payload}`);
        }
        if (format === "markdown") return text(`${header}\n\n${contentToMarkdown(content)}`);
        const limit = intValue(args.blockLimit, 200, 1, 2_000);
        const body = describeBlocks(content);
        const lines = body.split("\n");
        const clipped =
          lines.length > limit ? `${lines.slice(0, limit).join("\n")}\n…（共 ${lines.length} 个块，已显示前 ${limit} 个）` : body;
        return text(`${header}\n\n块列表：\n${clipped}`);
      },
    },
    {
      name: "docs_update_meta",
      label: "更新文档属性",
      description: "更新标题/图标/封面/收藏/文件夹/页面设置/页眉页脚/排序/锁定（不改正文）。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          title: { type: "string" },
          icon: { type: "string" },
          cover: { type: "string" },
          starred: { type: "boolean" },
          folderId: { type: "string" },
          parentId: { type: "string", description: "父页面 id；空串回根页面" },
          treeOrder: { type: "number", description: "同级排序，越小越前（Batch 9）" },
          page: { type: "object", description: "纸张/方向/页边距/旧页眉页脚" },
          pageSetup: {
            type: "object",
            description: "页眉/页脚/页码设置；null 清除",
          },
          locked: { type: "boolean" },
          expectedRevision: EXPECTED_REVISION_PARAM,
        },
        required: ["docId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const patch: Record<string, unknown> = {};
        for (const key of ["title", "icon", "cover", "folderId"] as const) {
          if (args[key] !== undefined) patch[key] = args[key];
        }
        if (typeof args.starred === "boolean") patch.starred = args.starred;
        if (typeof args.locked === "boolean") patch.locked = args.locked;
        if (args.parentId !== undefined) patch.parentId = args.parentId;
        if (args.treeOrder !== undefined) patch.treeOrder = args.treeOrder;
        if (args.page !== undefined) patch.page = args.page;
        if (args.pageSetup !== undefined) patch.pageSetup = args.pageSetup;
        if (!Object.keys(patch).length) {
          return failure("没有要更新的字段（title / icon / cover / starred / folderId / parentId / treeOrder / page / pageSetup / locked 至少给一个）");
        }
        const result = updateDoc(dbOf(context), docId, { ...patch, expectedRevision: args.expectedRevision });
        if (!result.ok) return failResult(result);
        const page = result.content.page;
        const pageLabel = page ? `${page.size} ${page.orientation === "landscape" ? "横向" : "纵向"} ${page.margin}` : "默认（A4 纵向 normal）";
        // Batch 15：页眉 / 页脚 / 页码摘要（旧文档回退 page.header/footer）。
        const headerFooter = pageSetupLabel(effectivePageSetup(result.content));
        const treeLabel = typeof result.item.treeOrder === "number" ? `排序 ${result.item.treeOrder}` : "无排序号";
        return text(
          `已更新《${result.item.title}》（id：${result.item.id}）。当前：图标 ${result.item.icon ?? "无"}，收藏 ${result.item.starred ? "是" : "否"}，文件夹 ${result.item.folderId ?? "根目录"}，${result.item.parentId ? `父页面 ${result.item.parentId}` : "根页面"}（${treeLabel}），${result.item.locked ? "已锁定（正文只读）" : "未锁定"}，页面 ${pageLabel}（${headerFooter}）。${result.warnings.length ? `\n注意：${result.warnings.join("；")}` : ""}`,
        );
      },
    },
    {
      name: "docs_replace_content",
      label: "替换文档正文",
      description: "整体替换正文（markdown 或 blocks）。会覆盖原内容，局部改用块工具。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          markdown: MARKDOWN_PARAM,
          blocks: BLOCK_ARRAY_PARAM,
          recordVersion: RECORD_VERSION_PARAM,
          expectedRevision: EXPECTED_REVISION_PARAM,
          forceUnlock: FORCE_UNLOCK_PARAM,
        },
        required: ["docId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const hasMarkdown = typeof args.markdown === "string" && args.markdown.trim().length > 0;
        if (!hasMarkdown && !Array.isArray(args.blocks)) return failure("需要 markdown 或 blocks 参数");
        const result = updateDoc(dbOf(context), docId, {
          ...(hasMarkdown ? { markdown: args.markdown } : { blocks: args.blocks }),
          recordVersion: args.recordVersion,
          expectedRevision: args.expectedRevision,
          forceUnlock: args.forceUnlock,
        });
        if (!result.ok) return failResult(result);
        return text(
          `已替换${docSummary(result.item)}的正文：现在 ${result.item.blockCount} 块、${result.item.words} 字${result.versioned ? "，已保存历史版本" : ""}。`,
        );
      },
    },
    {
      name: "docs_append_blocks",
      label: "追加块",
      description: "在文档末尾追加块，返回新块 id 与最新块数。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          markdown: MARKDOWN_PARAM,
          blocks: BLOCK_ARRAY_PARAM,
          recordVersion: RECORD_VERSION_PARAM,
          expectedRevision: EXPECTED_REVISION_PARAM,
          forceUnlock: FORCE_UNLOCK_PARAM,
        },
        required: ["docId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const hasMarkdown = typeof args.markdown === "string" && args.markdown.trim().length > 0;
        if (!hasMarkdown && !Array.isArray(args.blocks)) return failure("需要 markdown 或 blocks 参数");
        const result = insertDocBlocks(dbOf(context), docId, {
          ...(hasMarkdown ? { markdown: args.markdown } : { blocks: args.blocks }),
          recordVersion: args.recordVersion,
          expectedRevision: args.expectedRevision,
          forceUnlock: args.forceUnlock,
        });
        if (!result.ok) return failResult(result);
        return text(
          `已向${docSummary(result.item)}追加 ${result.inserted.length} 个块（id：${result.inserted.join(", ")}），现在 ${result.item.blockCount} 块、${result.item.words} 字。`,
        );
      },
    },
    {
      name: "docs_insert_blocks",
      label: "插入块",
      description: "在指定块后（after）或根级下标（index）插入块，返回新块 id。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          markdown: MARKDOWN_PARAM,
          blocks: BLOCK_ARRAY_PARAM,
          after: { type: "string" },
          index: { type: "number" },
          recordVersion: RECORD_VERSION_PARAM,
          expectedRevision: EXPECTED_REVISION_PARAM,
          forceUnlock: FORCE_UNLOCK_PARAM,
        },
        required: ["docId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const hasMarkdown = typeof args.markdown === "string" && args.markdown.trim().length > 0;
        if (!hasMarkdown && !Array.isArray(args.blocks)) return failure("需要 markdown 或 blocks 参数");
        if (args.after === undefined && args.index === undefined) {
          return failure("需要 after（参照块 id）或 index（根级下标）");
        }
        const result = insertDocBlocks(dbOf(context), docId, {
          ...(hasMarkdown ? { markdown: args.markdown } : { blocks: args.blocks }),
          after: args.after,
          index: args.index,
          recordVersion: args.recordVersion,
          expectedRevision: args.expectedRevision,
          forceUnlock: args.forceUnlock,
        });
        if (!result.ok) return failResult(result);
        return text(
          `已在${docSummary(result.item)}中插入 ${result.inserted.length} 个块（id：${result.inserted.join(", ")}），现在 ${result.item.blockCount} 块。`,
        );
      },
    },
    {
      name: "docs_update_block",
      label: "更新块",
      description: "按块 id 更新（patch 合并/block 替换）；先 docs_read 取 id。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          blockId: BLOCK_ID_PARAM,
          patch: { type: "object" },
          block: { type: "object" },
          recordVersion: RECORD_VERSION_PARAM,
          expectedRevision: EXPECTED_REVISION_PARAM,
          forceUnlock: FORCE_UNLOCK_PARAM,
        },
        required: ["docId", "blockId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        const blockId = cleanText(args.blockId, 80);
        if (!docId) return failure("缺少 docId");
        if (!blockId) return failure("缺少 blockId");
        if (args.patch === undefined && args.block === undefined) return failure("需要 patch 或 block 参数");
        const result = updateDocBlock(dbOf(context), docId, blockId, {
          patch: args.patch,
          block: args.block,
          recordVersion: args.recordVersion,
          expectedRevision: args.expectedRevision,
          forceUnlock: args.forceUnlock,
        });
        if (!result.ok) return failResult(result);
        return text(
          `已更新块 ${blockId}（${TYPE_LABELS[result.block.type] ?? result.block.type}：${previewText(spanText(result.block) || result.block.text || "", 60) || "—"}）。文档现在 ${result.item.blockCount} 块、${result.item.words} 字。`,
        );
      },
    },
    {
      name: "docs_delete_block",
      label: "删除块",
      description: "删除块及其子块，不可恢复。返回最新块数与字数。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          blockId: BLOCK_ID_PARAM,
          recordVersion: RECORD_VERSION_PARAM,
          expectedRevision: EXPECTED_REVISION_PARAM,
          forceUnlock: FORCE_UNLOCK_PARAM,
        },
        required: ["docId", "blockId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        const blockId = cleanText(args.blockId, 80);
        if (!docId || !blockId) return failure("需要 docId 和 blockId");
        const result = deleteDocBlock(dbOf(context), docId, blockId, {
          recordVersion: args.recordVersion,
          expectedRevision: args.expectedRevision,
          forceUnlock: args.forceUnlock,
        });
        if (!result.ok) return failResult(result);
        return text(`已删除块 ${blockId}。文档现在 ${result.item.blockCount} 块、${result.item.words} 字。`);
      },
    },
    {
      name: "docs_move_block",
      label: "移动块",
      description: "移动块到某块之后（after）或折叠块下（parent）。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          blockId: BLOCK_ID_PARAM,
          after: { type: "string" },
          parent: { type: "string" },
          recordVersion: RECORD_VERSION_PARAM,
          expectedRevision: EXPECTED_REVISION_PARAM,
          forceUnlock: FORCE_UNLOCK_PARAM,
        },
        required: ["docId", "blockId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        const blockId = cleanText(args.blockId, 80);
        if (!docId || !blockId) return failure("需要 docId 和 blockId");
        if (args.after === undefined && args.parent === undefined) return failure("需要 after 或 parent 参数");
        const result = moveDocBlock(dbOf(context), docId, blockId, {
          after: args.after,
          parent: args.parent,
          recordVersion: args.recordVersion,
          expectedRevision: args.expectedRevision,
          forceUnlock: args.forceUnlock,
        });
        if (!result.ok) return failResult(result);
        return text(
          `已移动块 ${blockId}${args.parent ? ` 到折叠块 ${cleanText(args.parent, 80)} 下` : ` 到 ${cleanText(args.after, 80)} 之后`}。文档现在 ${result.item.blockCount} 块。`,
        );
      },
    },
    {
      name: "docs_duplicate_block",
      label: "复制块",
      description: "复制块（含子块）到原块之后，返回新块 id。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          blockId: BLOCK_ID_PARAM,
          recordVersion: RECORD_VERSION_PARAM,
          expectedRevision: EXPECTED_REVISION_PARAM,
          forceUnlock: FORCE_UNLOCK_PARAM,
        },
        required: ["docId", "blockId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        const blockId = cleanText(args.blockId, 80);
        if (!docId || !blockId) return failure("需要 docId 和 blockId");
        const result = duplicateDocBlock(dbOf(context), docId, blockId, {
          recordVersion: args.recordVersion,
          expectedRevision: args.expectedRevision,
          forceUnlock: args.forceUnlock,
        });
        if (!result.ok) return failResult(result);
        return text(`已复制块 ${blockId} → 新块 ${result.block.id}。文档现在 ${result.item.blockCount} 块、${result.item.words} 字。`);
      },
    },
    {
      name: "docs_replace_text",
      label: "查找替换文本",
      description: "全文查找替换。all 默认 true，返回替换次数。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          find: { type: "string" },
          replace: { type: "string" },
          all: { type: "boolean" },
          recordVersion: RECORD_VERSION_PARAM,
          expectedRevision: EXPECTED_REVISION_PARAM,
          forceUnlock: FORCE_UNLOCK_PARAM,
        },
        required: ["docId", "find", "replace"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        if (typeof args.find !== "string" || !args.find.trim()) return failure("缺少 find");
        const result = replaceDocText(dbOf(context), docId, {
          find: args.find,
          replace: typeof args.replace === "string" ? args.replace : "",
          all: args.all,
          recordVersion: args.recordVersion,
          expectedRevision: args.expectedRevision,
          forceUnlock: args.forceUnlock,
        });
        if (!result.ok) return failResult(result);
        return text(
          result.replaced === 0
            ? `没有在文档中找到「${cleanText(args.find, 100)}」。`
            : `已在${docSummary(result.item)}中替换 ${result.replaced} 处。`,
        );
      },
    },
    {
      name: "docs_add_comment",
      label: "添加评论",
      description:
        "添加评论；parentId 回复，anchor 图片区域，attachments 发图；正文支持粗/斜/删/码/链接与 @ 提及 token。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          body: { type: "string", description: "正文 Markdown：粗/斜/删/代码/链接/@提及" },
          blockId: BLOCK_ID_PARAM,
          anchorText: { type: "string" },
          anchor: IMAGE_COMMENT_ANCHOR_PARAM,
          attachments: COMMENT_ATTACHMENTS_PARAM,
          author: { type: "string" },
          parentId: { type: "string" },
          expectedRevision: EXPECTED_REVISION_PARAM,
        },
        required: ["docId", "body"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const result = addComment(
          dbOf(context),
          docId,
          {
            body: args.body,
            blockId: args.blockId,
            anchorText: args.anchorText,
            anchor: args.anchor,
            attachments: args.attachments,
            author: args.author,
            parentId: args.parentId,
            expectedRevision: args.expectedRevision,
          },
          context.store,
        );
        if (!result.ok) return failResult(result);
        const anchorNote = result.comment.anchor ? `，图片区域：${imageCommentAnchorLabel(result.comment.anchor)}` : "";
        // Batch 7 / 14：正文里的 @提及 token 已由服务层规范化，这里回显提及数量便于 Agent 确认；
        // 富文本格式（粗/斜/删/代码/链接）不额外回显，非法格式由服务层 warnings 中文提示。
        const mentionCount = parseCommentRichText(result.comment.body).mentions.length;
        const mentionNote = mentionCount ? `，@提及 ${mentionCount} 处` : "";
        // Batch 8：图片附件（服务层已校验并规范化成本地 URL）。
        const attachmentCount = result.comment.attachments?.length ?? 0;
        const attachmentNote = attachmentCount ? `，图片附件 ${attachmentCount} 个` : "";
        const warningNote = result.warnings.length ? `；${result.warnings.join("；")}` : "";
        return text(
          `已添加${result.comment.parentId ? "回复" : "评论"}（id：${result.comment.id}，作者：${result.comment.author}${result.comment.blockId ? `，关联块：${result.comment.blockId}` : ""}${anchorNote}${mentionNote}${attachmentNote}）${warningNote}。`,
        );
      },
    },
    {
      name: "docs_list_comments",
      label: "列出评论",
      description: "按线程列出评论（根评论 + replies），可按 resolved 过滤；正文格式按纯文本、@提及转纯文本、图片附件显示数量。",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          resolved: { type: "boolean" },
        },
        required: ["docId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const result = listComments(dbOf(context), docId, {
          resolved: typeof args.resolved === "boolean" ? args.resolved : undefined,
        });
        if (!result.ok) return failResult(result);
        if (!result.comments.length) return text("这篇文档还没有评论。");
        const attachmentNote = (comment: { attachments?: readonly { size: number }[] }) =>
          comment.attachments?.length ? `（图片附件 ${comment.attachments.length} 张）` : "";
        const lines: string[] = [];
        for (const thread of result.comments) {
          const anchorNote = thread.anchor ? `（图片${imageCommentAnchorLabel(thread.anchor)}）` : "";
          // Batch 7 / 14：@提及 token 转成可读的 @名字 / @标题；Markdown 格式标记剥掉按纯文本展示。
          lines.push(
            `- [${thread.id}] ${thread.resolved ? "✅ 已解决" : "💬 未解决"} ${thread.author}（${formatDate(thread.createdAt)}）${thread.blockId ? ` @块 ${thread.blockId}` : ""}${anchorNote}${attachmentNote(thread)}：${previewText(commentRichTextToPlainText(thread.body), 120)}`,
          );
          for (const reply of thread.replies) {
            lines.push(
              `    ↳ 回复 [${reply.id}] ${reply.author}（${formatDate(reply.createdAt)}）${attachmentNote(reply)}：${previewText(commentRichTextToPlainText(reply.body), 100)}`,
            );
          }
        }
        return text(
          `共 ${result.comments.length} 条评论线程（含 ${result.replies} 条回复，未解决 ${result.unresolvedRoots} 条）：\n${lines.join("\n")}`,
        );
      },
    },
    {
      name: "docs_resolve_comment",
      label: "解决评论",
      description: "标记评论已解决或重新打开。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          commentId: { type: "string" },
          resolved: { type: "boolean" },
          body: { type: "string", description: "新正文（含 Markdown / @提及）" },
          expectedRevision: EXPECTED_REVISION_PARAM,
        },
        required: ["docId", "commentId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        const commentId = cleanText(args.commentId, 80);
        if (!docId || !commentId) return failure("需要 docId 和 commentId");
        const result = updateComment(dbOf(context), docId, commentId, {
          resolved: typeof args.resolved === "boolean" ? args.resolved : true,
          body: args.body,
          expectedRevision: args.expectedRevision,
        });
        if (!result.ok) return failResult(result);
        return text(`评论 ${commentId} 已${result.comment.resolved ? "标记为已解决" : "重新打开"}。`);
      },
    },
    {
      name: "docs_delete_comment",
      label: "删除评论",
      description: "删除评论；删根评论会级联删除其回复（不可恢复）。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          commentId: { type: "string" },
          expectedRevision: EXPECTED_REVISION_PARAM,
        },
        required: ["docId", "commentId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        const commentId = cleanText(args.commentId, 80);
        if (!docId || !commentId) return failure("需要 docId 和 commentId");
        const result = deleteComment(dbOf(context), docId, commentId, args.expectedRevision);
        if (!result.ok) return failResult(result);
        return text(
          result.repliesDeleted > 0
            ? `已删除评论 ${commentId} 及其 ${result.repliesDeleted} 条回复。`
            : `已删除评论 ${commentId}。`,
        );
      },
    },
    {
      name: "docs_get_outline",
      label: "提取文档大纲",
      description: "提取标题级大纲（H1-H6，含块 id），用于定位章节。",
      risk: "read",
      parameters: {
        type: "object",
        properties: { docId: DOC_ID_PARAM, max: { type: "number" } },
        required: ["docId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const result = getDoc(dbOf(context), docId);
        if (!result.ok) return failResult(result);
        const outline = extractOutline(result.content);
        if (!outline.length) {
          return text(`《${result.item.title}》还没有标题（H1-H6），无法生成大纲；可先用 docs_update_block 把块转换为 heading。`);
        }
        const max = intValue(args.max, 100, 1, 400);
        const visible = outline.slice(0, max);
        const lines = visible.map(
          (entry) =>
            `${"  ".repeat(Math.min(entry.depth, 4))}- [${entry.blockId}] H${entry.level} ${previewText(entry.text || "（空标题）", 100)}`,
        );
        const more = outline.length > visible.length ? `\n…（共 ${outline.length} 个标题，已显示前 ${visible.length} 个）` : "";
        return text(`《${result.item.title}》共 ${outline.length} 个标题：\n${lines.join("\n")}${more}`);
      },
    },
    {
      name: "docs_list_versions",
      label: "列出版本历史",
      description: "列出文档版本历史（最多 50 个）。",
      risk: "read",
      parameters: {
        type: "object",
        properties: { docId: DOC_ID_PARAM, limit: { type: "number" } },
        required: ["docId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const result = listVersions(dbOf(context), docId, intValue(args.limit, 20, 1, 50));
        if (!result.ok) return failResult(result);
        if (!result.versions.length) return text("这篇文档还没有历史版本（内容修改超过 5 分钟或手动保存后会产生）。");
        const lines = result.versions.map(
          (version, index) =>
            `${index + 1}. [${version.id}] ${version.label ?? "版本"} · ${formatDate(version.createdAt)} · 标题「${version.title}」 · ${version.size} 字节`,
        );
        return text(`《${docId}》共 ${result.versions.length} 个版本：\n${lines.join("\n")}`);
      },
    },
    {
      name: "docs_restore_version",
      label: "恢复历史版本",
      description: "恢复文档到历史版本，恢复前自动备份。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          versionId: { type: "string" },
          expectedRevision: EXPECTED_REVISION_PARAM,
          forceUnlock: FORCE_UNLOCK_PARAM,
        },
        required: ["docId", "versionId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        const versionId = cleanText(args.versionId, 80);
        if (!docId || !versionId) return failure("需要 docId 和 versionId");
        const result = restoreVersion(dbOf(context), docId, versionId, args.expectedRevision, args.forceUnlock);
        if (!result.ok) return failResult(result);
        return text(
          `已恢复到版本 ${versionId}（原版本时间 ${formatDate(result.version.createdAt)}）。${docSummary(result.item)}，当前 ${result.item.blockCount} 块、${result.item.words} 字。`,
        );
      },
    },
    {
      name: "docs_export",
      label: "导出文档",
      description: "导出 Markdown/HTML/DOCX，返回文件相对路径。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          format: { type: "string", enum: ["md", "html", "docx"] },
        },
        required: ["docId"],
      },
      async execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const view = exportView(dbOf(context), docId);
        if (!view.ok) return failResult(view);
        const format = cleanText(args.format, 10) || "md";
        if (format !== "md" && format !== "html" && format !== "docx") return failure("format 必须是 md / html / docx");
        // Batch 9：HTML 导出按 subpage_list 设置渲染子页面树（一层孙页面足够显示 2 层）。
        const subpages = listSubpages(dbOf(context), docId, { depth: 2 });
        const exported = await exportDoc(context.store, view.row, view.content, format, {
          subpages: subpages.ok ? subpages.subpages : [],
        });
        if (!exported.ok) return failure(exported.error);
        // Batch 15：Markdown 不表达页眉 / 页脚 / 页码，导出时给中文提示（不阻断导出）。
        const notice = format === "md" ? pageSetupExportNotice(view.content) : "";
        return text(
          `已导出《${view.row.title}》（${format.toUpperCase()}，${exported.file.buffer.length} 字节）：\n${exported.file.relativePath}\n相对路径位于用户的 files 目录下，可用 read_file 读取 md/html 文件，或直接下载。${notice ? `\n注意：${notice}` : ""}`,
        );
      },
    },
    {
      name: "docs_duplicate",
      label: "复制文档",
      description: "复制文档为新文档（含正文，不含评论/版本）。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          title: { type: "string" },
          expectedRevision: EXPECTED_REVISION_PARAM,
        },
        required: ["docId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const result = duplicateDoc(dbOf(context), docId, args.title, args.expectedRevision);
        if (!result.ok) return failResult(result);
        return text(`已复制为《${result.item.title}》（id：${result.item.id}，${result.item.blockCount} 块、${result.item.words} 字）。`);
      },
    },
    {
      name: "docs_trash",
      label: "移入回收站",
      description: "移入回收站（可恢复）。",
      risk: "write",
      parameters: {
        type: "object",
        properties: { docId: DOC_ID_PARAM, expectedRevision: EXPECTED_REVISION_PARAM },
        required: ["docId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const result = trashDoc(dbOf(context), docId, args.expectedRevision);
        if (!result.ok) return failResult(result);
        const promoted = result.promotedChildren
          ? `（${result.promotedChildren} 个子页面已提升为根页面）`
          : "";
        return text(`已把《${result.item.title}》（id：${docId}）移入回收站${promoted}，可随时用 docs_restore 恢复。`);
      },
    },
    {
      name: "docs_restore",
      label: "从回收站恢复",
      description: "从回收站恢复文档。",
      risk: "write",
      parameters: {
        type: "object",
        properties: { docId: DOC_ID_PARAM, expectedRevision: EXPECTED_REVISION_PARAM },
        required: ["docId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const result = restoreDoc(dbOf(context), docId, args.expectedRevision);
        if (!result.ok) return failResult(result);
        return text(`已恢复《${result.item.title}》（id：${docId}）到正常文档列表。`);
      },
    },
    {
      name: "docs_delete",
      label: "彻底删除文档",
      description: "永久删除文档及评论/版本，不可恢复。仅用户明确要求时用。",
      risk: "dangerous",
      parameters: {
        type: "object",
        properties: { docId: DOC_ID_PARAM, expectedRevision: EXPECTED_REVISION_PARAM },
        required: ["docId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const result = deleteDoc(dbOf(context), docId, args.expectedRevision);
        if (!result.ok) return failResult(result);
        const promoted = result.promotedChildren
          ? `；${result.promotedChildren} 个子页面已提升为根页面`
          : "";
        return text(`已彻底删除文档《${result.title}》（id：${docId}）及其评论与版本历史${promoted}，不可恢复。`);
      },
    },
    {
      name: "docs_get_stats",
      label: "文档统计",
      description: "返回字数/字符数/块数/阅读分钟与评论版本数。",
      risk: "read",
      parameters: { type: "object", properties: { docId: DOC_ID_PARAM }, required: ["docId"] },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const result = getDocStats(dbOf(context), docId);
        if (!result.ok) return failResult(result);
        return text(
          `文档统计（id：${docId}）：${result.stats.words} 字 / ${result.stats.chars} 字符 / ${result.stats.blocks} 块 / 预计阅读 ${result.stats.readingMinutes} 分钟；评论 ${result.comments} 条（已解决 ${result.resolvedComments}）；历史版本 ${result.versions} 个。`,
        );
      },
    },
    {
      name: "docs_upload_image",
      label: "上传图片",
      description: "上传 dataUrl 或用户 files 工作区图片为文档图片；给 docId 时插入图片块。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          dataUrl: { type: "string" },
          path: { type: "string", description: "用户 files 工作区内的图片路径" },
          alt: { type: "string" },
          width: { type: "number" },
          caption: { type: "string" },
          align: { type: "string", enum: ["left", "center", "right"] },
          docId: { type: "string" },
          afterBlockId: { type: "string", description: "插入到该块之后" },
          expectedRevision: EXPECTED_REVISION_PARAM,
          forceUnlock: FORCE_UNLOCK_PARAM,
        },
      },
      execute(context, args) {
        const dataUrl = typeof args.dataUrl === "string" && args.dataUrl.trim() ? args.dataUrl : undefined;
        const filePath = typeof args.path === "string" && args.path.trim() ? args.path : undefined;
        if (dataUrl && filePath) return failure("dataUrl 与 path 只能提供一个");
        if (!dataUrl && !filePath) return failure("需要 dataUrl 或 path（用户 files 工作区内的图片文件）");
        const saved = dataUrl
          ? saveImageUpload(context.store, { dataUrl })
          : saveImageUploadFromPath(context.store, { path: filePath });
        if (!saved.ok) return failure(saved.error);
        const alt = cleanText(args.alt, 500);
        const rawWidth = Number(args.width);
        const width = Number.isFinite(rawWidth) && rawWidth > 0 ? Math.max(1, Math.min(100, Math.round(rawWidth))) : 0;
        const caption = cleanText(args.caption, 300);
        const align = args.align === "left" || args.align === "right" || args.align === "center" ? args.align : undefined;
        const summary = `url: ${saved.url}\nmime: ${saved.mime}\nsize: ${saved.size}${alt ? `\nalt: ${alt}` : ""}${
          caption ? `\ncaption: ${caption}` : ""
        }${width > 0 ? `\nwidth: ${width}%` : ""}${align ? `\nalign: ${align}` : ""}`;
        const docId = cleanText(args.docId, 80);
        if (!docId) {
          return text(`已上传图片：\n${summary}\n传入 docId（可选 afterBlockId）可同时插入图片块。`);
        }
        const after = cleanText(args.afterBlockId, 80) || undefined;
        const result = insertDocBlocks(dbOf(context), docId, {
          blocks: [
            {
              type: "image",
              src: saved.url,
              ...(alt ? { alt } : {}),
              ...(width > 0 ? { width } : {}),
              ...(caption ? { caption } : {}),
              ...(align ? { align } : {}),
            },
          ],
          ...(after ? { after } : {}),
          expectedRevision: args.expectedRevision,
          forceUnlock: args.forceUnlock,
        });
        if (!result.ok) return failResult(result);
        const blockId = result.inserted[0];
        return text(
          `已上传图片并插入${docSummary(result.item)}：\nblockId: ${blockId}\ndocId: ${docId}\n${summary}\n${after ? `位置：块 ${after} 之后` : "位置：文档末尾"}`,
        );
      },
    },
    {
      name: "docs_translate",
      label: "整篇翻译生成副本",
      description: "整篇翻译为中文/英文并生成新文档副本（保留结构），返回新文档 id。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          target: { type: "string", enum: ["zh", "en"], description: "目标语言，缺省自动判断" },
          title: { type: "string", description: "可选译文标题" },
          expectedRevision: EXPECTED_REVISION_PARAM,
        },
        required: ["docId"],
      },
      async execute(context, args) {
        const docId = cleanText(args.docId, 80);
        if (!docId) return failure("缺少 docId");
        const result = await runDocsTranslate(context.store, dbOf(context), docId, {
          target: args.target,
          title: args.title,
          expectedRevision: args.expectedRevision,
        });
        if (!result.ok) return failResult(result);
        const parent = result.item.parentId ? `父页面：${result.item.parentId}，` : "";
        const warnings = result.warnings.length ? `\n注意：${result.warnings.join("；")}` : "";
        return text(
          `已整篇翻译并生成副本《${result.translatedTitle}》（id：${result.item.id}，源文档：${result.sourceDocId}，${parent}${result.stats.blocks} 块 / ${result.stats.chars} 字符 / ${formatSize(result.stats.bytes)}）。原文未被修改，副本在文档列表中显示「译文」徽标。${warnings}`,
        );
      },
    },
    {
      name: "docs_compare_versions",
      label: "对比版本差异",
      description: "对比历史版本与当前正文（或另一版本）的结构化差异，返回摘要与前 N 处。",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          docId: DOC_ID_PARAM,
          versionId: { type: "string" },
          against: { type: "string", description: "current 或版本 id" },
          maxDiffs: { type: "number", description: "最多展示几处差异" },
        },
        required: ["docId", "versionId"],
      },
      execute(context, args) {
        const docId = cleanText(args.docId, 80);
        const versionId = cleanText(args.versionId, 80);
        if (!docId || !versionId) return failure("需要 docId 和 versionId");
        const against = cleanText(args.against, 80) || "current";
        const result = compareVersions(dbOf(context), docId, versionId, against);
        if (!result.ok) return failResult(result);
        const same = result.blocks.filter((block) => block.kind === "same").length;
        const label = (side: typeof result.from): string =>
          side.kind === "current"
            ? `当前正文（版本 ${side.revision ?? "?"}）`
            : `版本「${side.label ?? side.title ?? side.id}」（${formatDate(side.createdAt)}）`;
        const header = `《${result.from.title ?? ""}》对比 ${label(result.from)} → ${label(result.to)}：新增 ${result.summary.added} 块、删除 ${result.summary.removed} 块、修改 ${result.summary.modified} 块（未变更 ${same} 块）。`;
        const max = intValue(args.maxDiffs, 10, 1, 50);
        const lines: string[] = [];
        let shown = 0;
        for (const block of result.blocks) {
          if (block.kind === "same") continue;
          if (shown >= max) break;
          shown += 1;
          const typeLabel = TYPE_LABELS[block.type] ?? block.type;
          if (block.kind === "added") {
            lines.push(`${shown}. 新增 [${block.blockId}] ${typeLabel}：${previewText(diffTextOf(block.after!), 100)}`);
            continue;
          }
          if (block.kind === "removed") {
            lines.push(`${shown}. 删除 [${block.blockId}] ${typeLabel}：${previewText(diffTextOf(block.before!), 100)}`);
            continue;
          }
          const beforeText = previewText(diffTextOf(block.before ?? block.after!), 60);
          const afterText = previewText(diffTextOf(block.after ?? block.before!), 60);
          lines.push(
            `${shown}. 修改 [${block.blockId}] ${typeLabel}${block.fields?.length ? `（${block.fields.join("、")}）` : ""}：「${beforeText}」→「${afterText}」`,
          );
        }
        const changed = result.summary.added + result.summary.removed + result.summary.modified;
        if (!changed) return text(`${header}\n两个版本内容一致，没有需要展示的差异。`);
        const more = changed > shown ? `\n…（共 ${changed} 处差异，已展示前 ${shown} 处）` : "";
        return text(`${header}\n${lines.join("\n")}${more}`);
      },
    },
    {
      name: "docs_import_docx",
      label: "导入 Word 文档",
      description: "把 .docx（base64 或用户 files 工作区 path）导入为在线文档，返回 id、块数与警告。",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          dataBase64: { type: "string", description: ".docx 文件 base64" },
          path: { type: "string", description: "files 工作区内的 .docx 路径" },
          title: { type: "string" },
          folderId: { type: "string" },
          parentId: { type: "string", description: "父页面 id（子页面）" },
        },
      },
      execute(context, args) {
        const hasBase64 = typeof args.dataBase64 === "string" && args.dataBase64.trim().length > 0;
        const hasPath = typeof args.path === "string" && args.path.trim().length > 0;
        if (!hasBase64 && !hasPath) return failure("需要 dataBase64 或 path（用户 files 工作区内的 .docx 文件）");
        if (hasBase64 && hasPath) return failure("dataBase64 与 path 只能提供一个");
        const result = importDocx(dbOf(context), context.store, {
          ...(hasBase64 ? { dataBase64: args.dataBase64 } : { path: args.path }),
          title: args.title,
          folderId: args.folderId,
          parentId: args.parentId,
        });
        if (!result.ok) return failResult(result);
        const warnings = result.warnings.length ? `\n注意：${result.warnings.join("；")}` : "";
        const parent = result.item.parentId ? `父页面：${result.item.parentId}，` : "";
        return text(
          `已从 Word 导入《${result.item.title}》（id：${result.item.id}，${parent}${result.item.blockCount} 块、${result.item.words} 字）。${warnings}`,
        );
      },
    },
  ];
  // 写工具统一包一层冲突守卫：带 expectedRevision 的 409 转成中文 isError。
  return tools.map((tool) =>
    tool.risk === "read" || !tool.execute ? tool : { ...tool, execute: guardWriteTool(tool.execute) },
  );
}
