/**
 * 在线文档前端数据层：只发 HTTP，不缓存。所有函数返回服务端已规范化的载荷，
 * 编辑器据此保持「模型即真相」。
 */
import { officeDelete, officeDownloadFile, officeGet, officePatch, officePost } from "../api";
import type {
  DocAiRequest,
  DocAiResponse,
  DocAskRequest,
  DocAskResponse,
  DocComment,
  DocCommentAttachment,
  DocContent,
  DocDetail,
  DocExportFormat,
  DocListResponse,
  DocPatchResponse,
  DocPageSetup,
  DocStatsResponse,
  DocSubpageNode,
  DocTemplateCatalog,
  DocTranslateRequest,
  DocTranslateResponse,
  DocTreeNode,
  DocVersionDiff,
  DocVersionMeta,
  DocsItem,
  ImageCommentAnchor,
  UploadedFileInfo,
  UploadedImageInfo,
} from "./types";

const BASE = "/docs";

export interface ListDocsParams {
  trashed?: boolean;
  folderId?: string;
  starred?: boolean;
  query?: string;
  sort?: "updated" | "created" | "title";
  limit?: number;
}

export async function listDocs(params: ListDocsParams = {}): Promise<DocsItem[]> {
  const search = new URLSearchParams();
  if (params.trashed) search.set("trashed", "1");
  if (params.folderId) search.set("folder", params.folderId);
  if (params.starred) search.set("starred", "1");
  if (params.query) search.set("q", params.query);
  if (params.sort) search.set("sort", params.sort);
  if (params.limit) search.set("limit", String(params.limit));
  const suffix = search.size ? `?${search.toString()}` : "";
  const body = await officeGet<DocListResponse>(`${BASE}${suffix}`);
  return body.items ?? [];
}

export async function fetchDoc(id: string): Promise<DocDetail> {
  return officeGet<DocDetail>(`${BASE}/${encodeURIComponent(id)}`);
}

export interface CreateDocBody {
  title?: string;
  icon?: string;
  folderId?: string;
  /** 父页面 id（Batch 3 子页面）。 */
  parentId?: string;
  markdown?: string;
  blocks?: DocContent["blocks"];
}

export async function createDoc(body: CreateDocBody): Promise<DocsItem> {
  const payload = await officePost<DocDetail>(BASE, body);
  return payload.item;
}

/**
 * 直接子页面（页面树 / 子页面列表块）。
 * Batch 9：`depth=2` 时每个节点带 `children`（一层孙页面），供子页面列表块显示层级。
 */
export async function listSubpages(id: string, depth: 1 | 2 = 1): Promise<DocSubpageNode[]> {
  const suffix = depth === 2 ? "?depth=2" : "";
  const body = await officeGet<{ subpages: DocSubpageNode[] }>(
    `${BASE}/${encodeURIComponent(id)}/subpages${suffix}`,
  );
  return body.subpages ?? [];
}

/** 文档首页的页面树（按 parentId 递归；无父子关系时为平铺根页面列表）。 */
export async function fetchDocTree(): Promise<DocTreeNode[]> {
  const body = await officeGet<{ tree: DocTreeNode[] }>(`${BASE}/tree`);
  return body.tree ?? [];
}

/** 模板库（Batch 4）：20 套 / 6 分类，模板内容是 Markdown。 */
export async function fetchTemplates(): Promise<DocTemplateCatalog> {
  const body = await officeGet<{ categories?: DocTemplateCatalog["categories"]; templates?: DocTemplateCatalog["templates"]; total?: number }>(
    `${BASE}/templates`,
  );
  return {
    categories: body.categories ?? [],
    templates: body.templates ?? [],
    total: body.total ?? body.templates?.length ?? 0,
  };
}

export interface PatchDocBody {
  title?: string;
  icon?: string | null;
  cover?: string | null;
  starred?: boolean;
  folderId?: string | null;
  /** 父页面 id：null / "" 移回根页面（Batch 3）。 */
  parentId?: string | null;
  /** 同父级排序号（Batch 9）：有限数字，越小越前。 */
  treeOrder?: number;
  content?: DocContent;
  markdown?: string;
  /** 页面设置（Batch 15）：页眉/页脚/页码；对象形式为局部补丁，null 清除。 */
  pageSetup?: DocPageSetup | null;
  recordVersion?: boolean;
  /** 文档锁定（Batch 4）：锁定时也允许（解锁 / 再加锁走元信息通道）。 */
  locked?: boolean;
  /** 图标尺寸 / 位置偏好（Batch 4，存 DocContent.meta）。 */
  iconSize?: "sm" | "md" | "lg";
  iconPosition?: "left" | "top";
  /** 锁定文档的内容写显式解锁（Batch 4）。 */
  forceUnlock?: boolean;
  /** 乐观并发：客户端最近一次读到的版本；过期时服务端返回 409 不覆盖。 */
  expectedRevision?: number;
}

export async function patchDoc(id: string, body: PatchDocBody): Promise<DocPatchResponse> {
  return officePatch<DocPatchResponse>(`${BASE}/${encodeURIComponent(id)}`, body);
}

/**
 * 页面树拖拽移动 / 同级排序（Batch 9）：`PATCH /docs/:id/tree`。
 * `parentId` 为 null / "" 表示移到根页面；`beforeId` / `afterId` 指定同级位置
 * （服务端据此重排该父级下的 treeOrder），也可直接传 `treeOrder`。
 * 严格校验：防环 / 深度 5 / 目标父页面存在；失败返回中文 400。
 */
export interface PatchDocTreeBody {
  parentId?: string | null;
  treeOrder?: number;
  beforeId?: string;
  afterId?: string;
  /** 乐观并发：页面树节点最近一次读到的 revision。 */
  expectedRevision?: number;
}

export async function patchDocTree(id: string, body: PatchDocTreeBody): Promise<DocPatchResponse> {
  return officePatch<DocPatchResponse>(`${BASE}/${encodeURIComponent(id)}/tree`, body);
}

export async function trashDoc(id: string): Promise<{ revision?: number }> {
  return officeDelete<{ revision?: number }>(`/docs/${encodeURIComponent(id)}`);
}

export async function restoreDoc(id: string): Promise<DocsItem> {
  const body = await officePost<{ item: DocsItem }>(`${BASE}/${encodeURIComponent(id)}/restore`);
  return body.item;
}

export async function duplicateDoc(id: string, title?: string): Promise<DocsItem> {
  const body = await officePost<{ item: DocsItem }>(`${BASE}/${encodeURIComponent(id)}/duplicate`, title ? { title } : {});
  return body.item;
}

export async function deleteDocForever(id: string): Promise<void> {
  await officeDelete(`/docs/${encodeURIComponent(id)}?force=1`);
}

export async function insertBlocks(
  id: string,
  body: { blocks?: DocContent["blocks"]; markdown?: string; after?: string; index?: number },
): Promise<DocPatchResponse & { inserted: string[] }> {
  return officePost<DocPatchResponse & { inserted: string[] }>(`${BASE}/${encodeURIComponent(id)}/blocks`, body);
}

export async function updateBlockApi(
  id: string,
  blockId: string,
  body: { patch?: Record<string, unknown>; block?: Record<string, unknown> },
): Promise<DocPatchResponse> {
  return officePatch<DocPatchResponse>(`${BASE}/${encodeURIComponent(id)}/blocks/${encodeURIComponent(blockId)}`, body);
}

export async function deleteBlockApi(id: string, blockId: string): Promise<DocPatchResponse> {
  return officeDelete<DocPatchResponse>(`${BASE}/${encodeURIComponent(id)}/blocks/${encodeURIComponent(blockId)}`);
}

export async function moveBlockApi(
  id: string,
  blockId: string,
  body: { after?: string; parent?: string },
): Promise<DocPatchResponse> {
  return officePost<DocPatchResponse>(`${BASE}/${encodeURIComponent(id)}/blocks/${encodeURIComponent(blockId)}/move`, body);
}

export async function duplicateBlockApi(id: string, blockId: string): Promise<DocPatchResponse> {
  return officePost<DocPatchResponse>(`${BASE}/${encodeURIComponent(id)}/blocks/${encodeURIComponent(blockId)}/duplicate`);
}

export async function listComments(id: string): Promise<DocComment[]> {
  const body = await officeGet<{ comments: DocComment[] }>(`${BASE}/${encodeURIComponent(id)}/comments`);
  return body.comments ?? [];
}

export async function addComment(
  id: string,
  body: {
    body: string;
    blockId?: string;
    anchorText?: string;
    author?: string;
    parentId?: string;
    /** 图片区域评论（Batch 6）：rect 为相对图片显示区域的 0–1 比例。 */
    anchor?: ImageCommentAnchor;
    /** 评论图片附件（Batch 8）：≤4 张，url 为 `/api/office/files/…`。 */
    attachments?: DocCommentAttachment[];
  },
): Promise<{ comment: DocComment; revision?: number }> {
  const payload = await officePost<{ comment: DocComment; revision?: number }>(
    `${BASE}/${encodeURIComponent(id)}/comments`,
    body,
  );
  return { comment: payload.comment, ...(typeof payload.revision === "number" ? { revision: payload.revision } : {}) };
}

export async function updateComment(
  id: string,
  commentId: string,
  body: { body?: string; resolved?: boolean },
): Promise<{ comment: DocComment; revision?: number }> {
  const payload = await officePatch<{ comment: DocComment; revision?: number }>(
    `${BASE}/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`,
    body,
  );
  return { comment: payload.comment, ...(typeof payload.revision === "number" ? { revision: payload.revision } : {}) };
}

export async function deleteComment(
  id: string,
  commentId: string,
): Promise<{ repliesDeleted: number; wasRoot: boolean; revision?: number }> {
  const payload = await officeDelete<{ repliesDeleted?: number; wasRoot?: boolean; revision?: number }>(
    `/docs/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`,
  );
  return {
    repliesDeleted: payload?.repliesDeleted ?? 0,
    wasRoot: payload?.wasRoot !== false,
    ...(typeof payload?.revision === "number" ? { revision: payload.revision } : {}),
  };
}

/**
 * 图片本地上传：把 FileReader 得到的 data URL 交给服务端落盘，返回可直接用于
 * image block `src` 的 `/api/office/files/<name>` URL。
 */
export async function uploadImage(name: string, dataUrl: string): Promise<UploadedImageInfo> {
  return officePost<UploadedImageInfo>(`/uploads`, { name, dataUrl });
}

/**
 * 文件 / 附件上传：JSON data URL → `POST /api/office/uploads/file`，返回可直接
 * 写进 file 块（url/name/mime/size）的载荷。允许 pdf/docx/xlsx/pptx/zip/txt/csv/md/图片。
 */
export async function uploadFile(name: string, mime: string, dataUrl: string): Promise<UploadedFileInfo> {
  return officePost<UploadedFileInfo>(`/uploads/file`, { name, mime, dataUrl });
}

export async function listVersions(id: string): Promise<DocVersionMeta[]> {
  const body = await officeGet<{ versions: DocVersionMeta[] }>(`${BASE}/${encodeURIComponent(id)}/versions`);
  return body.versions ?? [];
}

export async function createVersion(id: string, label?: string): Promise<{ version: DocVersionMeta; revision?: number }> {
  const body = await officePost<{ version: DocVersionMeta; revision?: number }>(
    `${BASE}/${encodeURIComponent(id)}/versions`,
    { label },
  );
  return { version: body.version, ...(typeof body.revision === "number" ? { revision: body.revision } : {}) };
}

export async function getVersionContent(
  id: string,
  versionId: string,
): Promise<{ version: DocVersionMeta; content: DocContent }> {
  return officeGet(`${BASE}/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}`);
}

/**
 * 版本对比（Batch 3）：`against` 缺省为 current（与当前正文对比），
 * 也可传另一个版本 id 做任意两版本对比。
 */
export async function getVersionDiff(
  id: string,
  versionId: string,
  against?: string,
): Promise<DocVersionDiff> {
  const suffix = against && against !== "current" ? `?against=${encodeURIComponent(against)}` : "";
  return officeGet<DocVersionDiff>(
    `${BASE}/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/diff${suffix}`,
  );
}

export async function restoreVersion(id: string, versionId: string): Promise<DocPatchResponse> {
  return officePost<DocPatchResponse>(`${BASE}/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/restore`);
}

export async function getDocStats(id: string): Promise<DocStatsResponse> {
  return officeGet<DocStatsResponse>(`${BASE}/${encodeURIComponent(id)}/stats`);
}

/**
 * AI 写作助手（Batch 5 / 8）：正文由服务端从当前文档生成 Markdown，客户端只传
 * 动作 / 选区 / 指令 / 翻译目标（Batch 8 增加 outline 生成大纲 / rewrite 改写，
 * 改写必须有 ≤2000 字的选区）；服务端不写库，返回纯文本结果与所用模型。
 */
export async function runDocAi(id: string, body: DocAiRequest): Promise<DocAiResponse> {
  return officePost<DocAiResponse>(`${BASE}/${encodeURIComponent(id)}/ai`, body);
}

/**
 * 与文档对话（Ask AI，Batch 13）：`POST /docs/:id/ask` 只读，由服务端从当前文档
 * 提取文本、按问题关键词 + 位置权重检索 ≤5 个引用块后交给已配置模型回答，返回
 * `{answer, model, citations, usedChars}`；不写库、不推进 revision。
 */
export async function askDoc(id: string, body: DocAskRequest): Promise<DocAskResponse> {
  return officePost<DocAskResponse>(`${BASE}/${encodeURIComponent(id)}/ask`, body);
}

/**
 * 整篇 AI 翻译生成副本（Batch 11）：服务端读取当前正文 → 模型整篇翻译 → 新建文档，
 * 返回 `{item（新文档）, warnings, sourceDocId, translatedTitle, stats, model}`；
 * 原文不写库。`target` 缺省自动判断，`title` 可选译文标题。
 */
export async function translateDoc(id: string, body: DocTranslateRequest = {}): Promise<DocTranslateResponse> {
  return officePost<DocTranslateResponse>(`${BASE}/${encodeURIComponent(id)}/translate`, body);
}

export function downloadDocExport(id: string, format: DocExportFormat, fallbackName: string): Promise<void> {
  return officeDownloadFile(`/docs/${encodeURIComponent(id)}/export?format=${format}`, `${fallbackName}.${format}`);
}

export async function importMarkdown(markdown: string, title?: string, folderId?: string): Promise<DocsItem> {
  const body = await officePost<{ item: DocsItem }>(`${BASE}/import`, {
    markdown,
    ...(title ? { title } : {}),
    ...(folderId ? { folderId } : {}),
  });
  return body.item;
}

export async function importDocxFile(
  dataBase64: string,
  options: { title?: string; folderId?: string } = {},
): Promise<{ item: DocsItem; warnings?: string[] }> {
  return officePost<{ item: DocsItem; warnings?: string[] }>(`${BASE}/import-docx`, {
    dataBase64,
    ...(options.title ? { title: options.title } : {}),
    ...(options.folderId ? { folderId: options.folderId } : {}),
  });
}
