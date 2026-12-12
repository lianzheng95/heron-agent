/**
 * 在线文档 HTTP 路由（契约见 docs/office-suite/API.md §1.2）。
 *
 * 所有路由都挂在每用户 router 上，因此天然继承 `x-user` 隔离；错误统一
 * `{ ok:false, code, error }` 形状，`error` 为中文且可操作。导出端点返回
 * 真实文件下载（RFC5987 中文文件名 + ASCII 回退）。
 */
import type express from "express";
import type { OfficeRouteContext } from "../types.js";
import { RevisionConflictError, readExpectedRevision } from "../revision.js";
import { boolValue, cleanText, objectBody } from "../util.js";
import { DOCS_AI_ACTION_LABELS, runDocsAi } from "./ai.js";
import { runDocsAsk } from "./ask.js";
import { runDocsTranslate } from "./translate.js";
import { exportDoc, pageSetupExportNotice } from "./export.js";
import { contentToMarkdown } from "./markdown.js";
import { DOC_TEMPLATE_CATEGORIES, DOC_TEMPLATES } from "./templates.js";
import { fileHeaders, readFileUpload, readImageUpload, saveFileUpload, saveImageUpload, uploadHeaders } from "./uploads.js";
import {
  type ServiceResult,
  addComment,
  compareVersions,
  createDoc,
  createVersion,
  deleteComment,
  deleteDoc,
  deleteDocBlock,
  duplicateDoc,
  duplicateDocBlock,
  exportView,
  getDoc,
  getDocStats,
  getDocTree,
  getVersion,
  importDoc,
  importDocx,
  insertDocBlocks,
  listComments,
  listDocs,
  listSubpages,
  listVersions,
  moveDocBlock,
  moveDocInTree,
  replaceDocText,
  restoreDoc,
  restoreVersion,
  trashDoc,
  updateComment,
  updateDoc,
  updateDocBlock,
} from "./service.js";

/** Accept either a settled service result or a thunk (which may throw a 409). */
type Respondable = ServiceResult<object> | (() => ServiceResult<object>);

function respond(res: express.Response, result: Respondable, status = 200): void {
  let resolved: ServiceResult<object>;
  try {
    resolved = typeof result === "function" ? result() : result;
  } catch (error) {
    // Optimistic concurrency: stale expectedRevision must reach the client with the
    // actual revision so it can refetch instead of silently overwriting content.
    if (error instanceof RevisionConflictError) {
      res.status(409).json({
        ok: false,
        code: error.code,
        error: error.message,
        revision: error.actual,
        expected: error.expected,
      });
      return;
    }
    throw error;
  }
  if (!resolved.ok) {
    res.status(resolved.status).json({ ok: false, code: resolved.code, error: resolved.error });
    return;
  }
  res.status(status).json(resolved);
}

/** Request body plus the optional `expectedRevision` from body or If-Match header. */
function revisionBody(req: express.Request): Record<string, unknown> {
  const body = objectBody(req.body);
  const expected = readExpectedRevision(req);
  if (expected !== undefined) body.expectedRevision = expected;
  return body;
}

function boolQuery(value: unknown): boolean {
  return value === "1" || value === true || value === "true";
}

/** `/docs/:id/export?format=` 的下载响应头：中文文件名 RFC5987 + ASCII 回退。 */
export function downloadHeaders(filename: string, mime: string): Record<string, string> {
  const ascii = filename.replace(/[^\x20-\x7E]/g, "_");
  return {
    "Content-Type": mime,
    "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    "Cache-Control": "no-store",
  };
}

export function registerDocsRoutes(router: express.Router, { db, store, fail }: OfficeRouteContext): void {
  const base = "/api/office/docs";

  // -------------------------------------------------------------- uploads
  // 在线文档编辑器「上传图片」：JSON data URL → 用户 files/office-uploads/。
  // 与文档同挂在每用户 router 上，天然继承 x-user 隔离。
  router.post("/api/office/uploads", (req, res) => {
    const result = saveImageUpload(store, objectBody(req.body));
    if (!result.ok) {
      res.status(result.status).json({ ok: false, code: result.code, error: result.error });
      return;
    }
    res.status(201).json(result);
  });

  // 通用文件上传（文件 / 附件块）：pdf/docx/xlsx/pptx/zip/txt/csv/md/png/jpg，
  // 落盘 `<user>/files/office-uploads/`，返回可直接写进 file 块的 url。
  router.post("/api/office/uploads/file", (req, res) => {
    const result = saveFileUpload(store, objectBody(req.body));
    if (!result.ok) {
      res.status(result.status).json({ ok: false, code: result.code, error: result.error });
      return;
    }
    res.status(201).json(result);
  });

  // 鉴权读取上传文件：先按图片白名单读取（保持既有 image 响应头），失败后再按
  // 通用文件白名单读取。两条路径都只允许 office-uploads 目录内的白名单文件名。
  router.get("/api/office/files/:name", (req, res) => {
    const image = readImageUpload(store, req.params.name);
    if (image.ok) {
      const headers = uploadHeaders(image.name, image.mime, image.size);
      for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
      res.status(200).end(image.buffer);
      return;
    }
    const file = readFileUpload(store, req.params.name);
    if (!file.ok) {
      res.status(file.status).json({ ok: false, code: file.code, error: file.error });
      return;
    }
    const headers = fileHeaders(file.name, file.mime, file.size);
    for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
    res.status(200).end(file.buffer);
  });

  // ------------------------------------------------------------------ list
  router.get(base, (req, res) => {
    const items = listDocs(db, {
      trashed: boolQuery(req.query.trashed),
      folderId: cleanText(req.query.folder, 80) || undefined,
      starred: boolQuery(req.query.starred),
      query: cleanText(req.query.q, 200) || undefined,
      sort:
        req.query.sort === "created" ? "created" : req.query.sort === "title" ? "title" : "updated",
      limit: Number(req.query.limit) || 200,
    });
    res.json({ ok: true, items, trashed: boolQuery(req.query.trashed), total: items.length });
  });

  // ------------------------------------------------------------ page tree
  // 注意：必须注册在 `GET /docs/:id` 之前，否则 "tree" 会被当成文档 id。
  router.get(`${base}/tree`, (_req, res) => {
    respond(res, getDocTree(db));
  });

  // 模板库（Batch 4）：20 套 / 6 分类，模板内容是 Markdown；
  // 新建时用 `POST /docs {markdown}` 走同一条块解析链路。
  router.get(`${base}/templates`, (_req, res) => {
    respond(res, () => ({
      ok: true as const,
      categories: DOC_TEMPLATE_CATEGORIES,
      total: DOC_TEMPLATES.length,
      templates: DOC_TEMPLATES,
    }));
  });

  router.get(`${base}/:id/subpages`, (req, res) => {
    // Batch 9：`?depth=2` 返回「直接子页面 + 一层孙页面」，供子页面列表块显示层级；
    // 缺省 depth=1 保持 Batch 3 的平铺结构（向后兼容）。
    const depth = req.query.depth === "2" ? 2 : 1;
    respond(res, listSubpages(db, req.params.id, { depth }));
  });

  // 页面树拖拽移动 / 同级排序（Batch 9）：body {parentId, treeOrder?, beforeId?, afterId?}。
  // 严格校验（防环 / 深度 5 / 目标父页面存在且未删除），失败返回中文 400；
  // 所有写端点一样支持 expectedRevision（body 或 if-match 头），过期返回 409。
  router.patch(`${base}/:id/tree`, (req, res) => {
    respond(res, () => moveDocInTree(db, req.params.id, revisionBody(req)));
  });

  // ---------------------------------------------------------------- create
  router.post(base, (req, res) => {
    const body = objectBody(req.body);
    respond(res, createDoc(db, body), 201);
  });

  // ---------------------------------------------------------------- import
  router.post(`${base}/import`, (req, res) => {
    const body = objectBody(req.body);
    respond(res, importDoc(db, body), 201);
  });

  // 导入 Word（.docx，Batch 3）：body {dataBase64, title?}；≤12MB；
  // 同一端点也接受 folderId / parentId（与新建文档一致）。
  router.post(`${base}/import-docx`, (req, res) => {
    const body = objectBody(req.body);
    respond(res, importDocx(db, store, body), 201);
  });
  // ------------------------------------------------------------------ read
  router.get(`${base}/:id`, (req, res) => {
    respond(res, getDoc(db, req.params.id));
  });

  // ----------------------------------------------------------------- patch
  router.patch(`${base}/:id`, (req, res) => {
    // Batch 15：body 还可带 `pageSetup`（页眉 / 页脚 / 页码开关 / 起始页，对象形式为局部补丁，
    // null 清除）；与其它写字段一样支持 expectedRevision 乐观并发。
    respond(res, () => updateDoc(db, req.params.id, revisionBody(req)));
  });

  // ---------------------------------------------------------------- delete
  router.delete(`${base}/:id`, (req, res) => {
    const force = boolValue(req.query.force) || boolQuery(req.query.force);
    const expected = readExpectedRevision(req);
    if (force) {
      respond(res, () => deleteDoc(db, req.params.id, expected));
      return;
    }
    respond(res, () => {
      const result = trashDoc(db, req.params.id, expected);
      if (!result.ok) return result;
      return {
        ok: true,
        trashed: true,
        item: result.item,
        revision: result.revision,
        promotedChildren: result.promotedChildren,
      };
    });
  });

  router.post(`${base}/:id/trash`, (req, res) => {
    respond(res, () => {
      const result = trashDoc(db, req.params.id, readExpectedRevision(req));
      if (!result.ok) return result;
      return {
        ok: true,
        trashed: true,
        item: result.item,
        revision: result.revision,
        promotedChildren: result.promotedChildren,
      };
    });
  });

  router.post(`${base}/:id/restore`, (req, res) => {
    respond(res, () => restoreDoc(db, req.params.id, readExpectedRevision(req)));
  });

  router.post(`${base}/:id/duplicate`, (req, res) => {
    const body = objectBody(req.body);
    respond(res, () => duplicateDoc(db, req.params.id, body.title, readExpectedRevision(req)), 201);
  });

  // ----------------------------------------------------------- block crud
  router.post(`${base}/:id/blocks`, (req, res) => {
    respond(res, () => insertDocBlocks(db, req.params.id, revisionBody(req)), 201);
  });

  router.patch(`${base}/:id/blocks/:blockId`, (req, res) => {
    respond(res, () => updateDocBlock(db, req.params.id, req.params.blockId, revisionBody(req)));
  });

  router.delete(`${base}/:id/blocks/:blockId`, (req, res) => {
    const body = revisionBody(req);
    respond(res, () =>
      deleteDocBlock(db, req.params.id, req.params.blockId, {
        expectedRevision: body.expectedRevision,
        forceUnlock: boolValue(body.forceUnlock),
      }),
    );
  });

  router.post(`${base}/:id/blocks/:blockId/move`, (req, res) => {
    respond(res, () => moveDocBlock(db, req.params.id, req.params.blockId, revisionBody(req)));
  });

  router.post(`${base}/:id/blocks/:blockId/duplicate`, (req, res) => {
    const body = revisionBody(req);
    respond(
      res,
      () =>
        duplicateDocBlock(db, req.params.id, req.params.blockId, {
          expectedRevision: body.expectedRevision,
          forceUnlock: boolValue(body.forceUnlock),
        }),
      201,
    );
  });

  // -------------------------------------------------------- replace text
  router.post(`${base}/:id/replace-text`, (req, res) => {
    respond(res, () => replaceDocText(db, req.params.id, revisionBody(req)));
  });

  // -------------------------------------------------------------- comments
  // Batch 6：POST 支持 `{body, blockId?, anchor?: {blockId, rect:{x,y,w,h}}}` 图片区域
  // 评论；anchor.rect 为相对图片显示区域的 0–1 比例。GET 的每条评论带 `anchor`（旧评论无该字段）。
  // Batch 7：`body` 是「纯文本 + @提及 token」（`@{user:名字}` / `@{doc:id:标题}` / `@{all}`），
  // 服务层写入时规范化（非法 token 降级为纯文本、正文 ≤4000），GET 原样返回规范正文。
  // Batch 8：POST 支持 `attachments`（≤4 张图片，单张 ≤5MB；元素为 `{url, mime, size, name}`
  // 或本地 URL / data URL 字符串），服务层校验后写入 attachments_json，GET 每条评论带
  // `attachments`（旧评论无该字段）；PATCH 不改附件。
  // Batch 14：`body` 从纯文本升级为**受限 Markdown 子集**（`**粗**` / `*斜*` / `~~删~~` /
  // `` `代码` `` / `[文字](https://…)` / 换行，与 @提及 token 共存；存储仍是 Markdown 原文），
  // POST / PATCH 服务层统一规范化（非法链接 / 未闭合标记降级纯文本 + 中文 warnings，正文
  // 按可见长度 ≤4000，原始 >8000 返回中文 400）；GET / POST / PATCH 的每条评论额外返回
  // `segments`（text/bold/italic/strike/code/link/mention 片段，前端按片段安全渲染）、
  // 写响应顶层带 `warnings[]`（中文格式降级提示）。无新增端点。
  router.get(`${base}/:id/comments`, (req, res) => {
    const resolvedRaw = req.query.resolved;
    const resolved = resolvedRaw === undefined ? undefined : boolQuery(resolvedRaw);
    respond(res, listComments(db, req.params.id, { resolved }));
  });

  router.post(`${base}/:id/comments`, (req, res) => {
    respond(res, () => addComment(db, req.params.id, revisionBody(req), store), 201);
  });

  router.patch(`${base}/:id/comments/:commentId`, (req, res) => {
    respond(res, () => updateComment(db, req.params.id, req.params.commentId, revisionBody(req)));
  });

  router.delete(`${base}/:id/comments/:commentId`, (req, res) => {
    respond(res, () =>
      deleteComment(db, req.params.id, req.params.commentId, readExpectedRevision(req)),
    );
  });

  // -------------------------------------------------------------- versions
  router.get(`${base}/:id/versions`, (req, res) => {
    respond(res, listVersions(db, req.params.id, Number(req.query.limit) || undefined));
  });

  router.post(`${base}/:id/versions`, (req, res) => {
    respond(res, () => createVersion(db, req.params.id, revisionBody(req)), 201);
  });

  router.get(`${base}/:id/versions/:versionId`, (req, res) => {
    respond(res, getVersion(db, req.params.id, req.params.versionId));
  });

  // 版本对比（Batch 3）：?against=current（默认）| <versionId>。
  router.get(`${base}/:id/versions/:versionId/diff`, (req, res) => {
    const against = cleanText(req.query.against, 80) || "current";
    respond(res, compareVersions(db, req.params.id, req.params.versionId, against));
  });

  router.post(`${base}/:id/versions/:versionId/restore`, (req, res) => {
    const body = revisionBody(req);
    respond(res, () =>
      restoreVersion(
        db,
        req.params.id,
        req.params.versionId,
        body.expectedRevision,
        boolValue(body.forceUnlock),
      ),
    );
  });

  // ----------------------------------------------------------------- stats
  router.get(`${base}/:id/stats`, (req, res) => {
    respond(res, getDocStats(db, req.params.id));
  });

  // ------------------------------------------------------------------ AI 助手
  // Batch 5：AI 写作助手（接 Heron 已配置模型）。body {action, selection?, instruction?, target?}；
  // 正文由服务端从当前文档生成 Markdown（客户端只传选区/指令），不写库。
  router.post(`${base}/:id/ai`, async (req, res) => {
    const view = getDoc(db, req.params.id);
    if (!view.ok) {
      res.status(view.status).json({ ok: false, code: view.code, error: view.error });
      return;
    }
    const body = objectBody(req.body);
    const result = await runDocsAi(store, {
      action: body.action,
      title: view.item.title,
      markdown: contentToMarkdown(view.content),
      selection: body.selection,
      instruction: body.instruction,
      target: body.target,
    });
    if (!result.ok) {
      const status =
        result.code === "ai_unavailable" ||
        result.code === "ai_bad_action" ||
        result.code === "ai_bad_selection" ||
        result.code === "ai_empty"
          ? 400
          : 502;
      res.status(status).json({ ok: false, code: result.code, error: result.error });
      return;
    }
    res.json(result);
  });

  // ------------------------------------------------ 与文档对话（Ask AI，Batch 13）
  // body {question, selection?, history?: [{role:"user"|"assistant", text}], insert?: false}：
  // 服务端按「问题分词 + 位置权重」从当前 blocks 确定性检索 ≤5 个引用块，再交给已配置
  // 模型基于引用回答；返回 {ok, answer, model, citations, usedChars}。**只读**：不写库、
  // 不推进 revision（insert 字段仅为协议占位，插入由前端走块写入 + expectedRevision）。
  router.post(`${base}/:id/ask`, async (req, res) => {
    const body = objectBody(req.body);
    const result = await runDocsAsk(store, db, req.params.id, {
      question: body.question,
      selection: body.selection,
      history: body.history,
      insert: body.insert,
    });
    respond(res, result);
  });

  // ---------------------------------------------------------------- 整篇翻译
  // Batch 11：POST /docs/:id/translate {target?:"zh"|"en", title?} —— 读取当前正文、
  // 交给已配置模型整篇翻译，再创建**新文档副本**（parentId / 图标 / 封面 / 页面设置继承，
  // meta.translatedFrom 记录来源；原文不写库、不推进 revision）。
  // 未配置模型 / 空文档 / 超长 → 400，AI 失败 / 超时 → 502，expectedRevision 过期 → 409。
  router.post(`${base}/:id/translate`, async (req, res) => {
    const body = revisionBody(req);
    try {
      const result = await runDocsTranslate(store, db, req.params.id, {
        target: body.target,
        title: body.title,
        expectedRevision: body.expectedRevision,
      });
      respond(res, result, result.ok ? 201 : 200);
    } catch (error) {
      if (error instanceof RevisionConflictError) {
        res.status(409).json({
          ok: false,
          code: error.code,
          error: error.message,
          revision: error.actual,
          expected: error.expected,
        });
        return;
      }
      throw error;
    }
  });

  // ---------------------------------------------------------------- export
  router.get(`${base}/:id/export`, async (req, res) => {
    const view = exportView(db, req.params.id);
    if (!view.ok) {
      res.status(view.status).json({ ok: false, code: view.code, error: view.error });
      return;
    }
    const format = cleanText(req.query.format, 10) || "md";
    // Batch 9：HTML 导出按 subpage_list 块的 showDepth / hideEmpty 渲染子页面树，
    // 因此这里把「直接子页面 + 一层孙页面」一起交给导出器（其它格式忽略）。
    const subpages = listSubpages(db, req.params.id, { depth: 2 });
    const exported = await exportDoc(store, view.row, view.content, format, {
      subpages: subpages.ok ? subpages.subpages : [],
    });
    if (!exported.ok) {
      fail(res, 400, "export_failed", exported.error);
      return;
    }
    const headers = downloadHeaders(exported.file.filename, exported.file.mime);
    for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
    res.setHeader("Content-Length", String(exported.file.buffer.length));
    // Batch 15：Markdown 无法表达页眉 / 页脚 / 页码，用响应头给出中文提示。
    const notice = format === "md" ? pageSetupExportNotice(view.content) : "";
    if (notice) res.setHeader("X-Office-Docs-Notice", encodeURIComponent(notice));
    res.status(200).end(exported.file.buffer);
  });
}

// 供 manifest.ts 的能力目录使用：端点清单保持与实现同步。
export const DOCS_API_ENDPOINTS = [
  "GET /api/office/docs?trashed=&folder=&starred=&q=&sort=",
  "GET /api/office/docs/tree",
  "GET /api/office/docs/templates",
  "POST /api/office/docs",
  "GET /api/office/docs/:id",
  "GET /api/office/docs/:id/subpages?depth=1|2",
  "PATCH /api/office/docs/:id",
  "PATCH /api/office/docs/:id/tree",
  "DELETE /api/office/docs/:id?force=1",
  "POST /api/office/docs/:id/restore",
  "POST /api/office/docs/:id/duplicate",
  "POST /api/office/docs/:id/blocks",
  "PATCH /api/office/docs/:id/blocks/:blockId",
  "DELETE /api/office/docs/:id/blocks/:blockId",
  "POST /api/office/docs/:id/blocks/:blockId/move",
  "POST /api/office/docs/:id/blocks/:blockId/duplicate",
  "POST /api/office/docs/:id/replace-text",
  "GET /api/office/docs/:id/comments",
  "POST /api/office/docs/:id/comments",
  "PATCH /api/office/docs/:id/comments/:commentId",
  "DELETE /api/office/docs/:id/comments/:commentId",
  "GET /api/office/docs/:id/versions",
  "POST /api/office/docs/:id/versions",
  "GET /api/office/docs/:id/versions/:versionId",
  "GET /api/office/docs/:id/versions/:versionId/diff?against=current|<versionId>",
  "POST /api/office/docs/:id/versions/:versionId/restore",
  "GET /api/office/docs/:id/stats",
  "POST /api/office/docs/:id/ai",
  "POST /api/office/docs/:id/ask",
  "POST /api/office/docs/:id/translate",
  "GET /api/office/docs/:id/export?format=md|html|docx",
  "POST /api/office/docs/import",
  "POST /api/office/docs/import-docx",
  "POST /api/office/docs/:id/trash",
  "POST /api/office/uploads",
  "POST /api/office/uploads/file",
  "GET /api/office/files/:name",
];
