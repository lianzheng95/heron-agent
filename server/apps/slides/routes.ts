/**
 * 在线演示——HTTP 路由（挂载在每用户 router 的 `/api/office/slides` 下）。
 *
 * 契约见 docs/office-suite/API.md §3.2。所有业务错误由 `SlidesError` 携带中文
 * 可操作信息与状态码；未知异常统一变成 `{ok:false, code:"slides_error"}`。
 *
 * 乐观并发（Round 5）：所有写路由都用 `readExpectedRevision(req)` 读取可选的
 * `expectedRevision`（body 字段或 `if-match` / `x-office-revision` 头）并传给服务层；
 * 过期版本抛 `RevisionConflictError` → 409 `{ok:false, code:"revision_conflict",
 * error, revision}`，客户端刷新后重试。写成功响应顶层带新的 `revision`。
 *
 * 导出走文件下载（RFC 5987 中文文件名 + ASCII fallback），参考 workbench 路由。
 */
import express from "express";
import { boolValue, cleanText, objectBody } from "../util.js";
import { RevisionConflictError, readExpectedRevision } from "../revision.js";
import type { OfficeRouteContext } from "../types.js";
import {
  SlidesError,
  addElements,
  addSlide,
  addSlideComment,
  clearElementAnimation,
  createCustomLayout,
  createDeck,
  deleteCustomLayout,
  deleteDeck,
  deleteElement,
  deleteSlide,
  deleteSlideComment,
  duplicateDeck,
  duplicateSlide,
  getDeckDetail,
  groupElements,
  importPptxDeck,
  listDecks,
  listSlideComments,
  replaceText,
  reorderSlides,
  resetLayout,
  restoreDeck,
  setElementAnimation,
  trashDeck,
  ungroupElements,
  updateDeck,
  updateElement,
  updateLayout,
  updateSlide,
  updateSlideComment,
} from "./service.js";
import { LAYOUT_LABELS, TRANSITION_LABELS, sizeCatalog } from "./layouts.js";
import { animationSummary } from "./model.js";
import { templateCategories, templateSummaries } from "./templates.js";
import { themes } from "./service.js";
import { deckSlidesForAi, normalizeSlidesAiAction, runSlidesAi, slideContextForAi } from "./ai.js";
import { buildHtml, buildPptx, collectPptxWarnings, exportFileName, HTML_MIME, PPTX_MIME } from "./export.js";
import { validatePrintOptions } from "./print.js";

type Fail = OfficeRouteContext["fail"];
type Handler = () => void;

function run(fail: Fail, res: express.Response, handler: Handler): void {
  try {
    handler();
  } catch (error) {
    // 乐观并发冲突：409 + 最新 revision，客户端据此重新拉取而不是覆盖。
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
    if (error instanceof SlidesError) {
      fail(res, error.status, error.code, error.message);
      return;
    }
    fail(res, 500, "slides_error", `演示操作失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

function parseForce(value: unknown): boolean {
  return boolValue(value) || String(value ?? "") === "1" || String(value ?? "") === "true";
}

/** 查询参数布尔值：缺省/空串用 fallback；`0` / `false` / `no` / `off` 为 false。 */
function boolQuery(value: unknown, fallback: boolean): boolean {
  const text = String(Array.isArray(value) ? value[0] : (value ?? ""))
    .trim()
    .toLowerCase();
  if (!text) return fallback;
  if (["0", "false", "no", "off"].includes(text)) return false;
  if (["1", "true", "yes", "on"].includes(text)) return true;
  return fallback;
}

export function registerSlidesRoutes(router: express.Router, { db, store, fail }: OfficeRouteContext): void {
  const base = "/api/office/slides";

  // ------------------------------------------------------------------ 列表/新建
  router.get(base, (req, res) => {
    run(fail, res, () => {
      const trashed = parseForce(req.query.trashed);
      const starred = parseForce(req.query.starred);
      const folderId = cleanText(req.query.folder, 80) || undefined;
      const query = cleanText(req.query.q, 200) || undefined;
      const items = listDecks(db, { trashed, starred, folderId, query });
      res.json({ ok: true, items, trashed });
    });
  });

  router.post(base, (req, res) => {
    run(fail, res, () => {
      const body = objectBody(req.body);
      const created = createDeck(db, {
        title: body.title,
        folderId: body.folderId,
        icon: body.icon,
        theme: body.theme,
        template: body.template,
        slides: body.slides,
        starred: body.starred,
        size: body.size,
        layouts: body.layouts,
      });
      res.status(201).json({ ok: true, id: created.id, item: created.item, deck: created.deck, revision: created.revision });
    });
  });

  // ------------------------------------------------- 元数据（必须放在 /:id 之前）
  router.get(`${base}/themes`, (_req, res) => {
    res.json({
      ok: true,
      themes: themes(),
      layouts: Object.entries(LAYOUT_LABELS).map(([id, label]) => ({ id, label })),
      transitions: Object.entries(TRANSITION_LABELS).map(([id, label]) => ({ id, label })),
      sizes: sizeCatalog(),
    });
  });

  router.get(`${base}/templates`, (_req, res) => {
    // Batch 3：模板摘要携带分类元数据；分类数组供列表页按「商务/科技/教育/…」分组。
    res.json({ ok: true, templates: templateSummaries(), categories: templateCategories() });
  });

  // ------------------------------------------------------------------ PPTX 导入
  // 契约：JSON `{pptxBase64, title?}`；同时兼容 `application/octet-stream` 二进制直传，
  // 让前端的大文件（> 全局 JSON 6MB 上限）也能真正导入。
  const importBody = express.raw({
    type: ["application/octet-stream", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    limit: "16mb",
  });
  router.post(`${base}/import`, importBody, (req, res) => {
    run(fail, res, () => {
      const isBinary = Buffer.isBuffer(req.body);
      const body = isBinary ? {} : objectBody(req.body);
      const queryTitle = cleanText(req.query.title, 200) || undefined;
      const queryFolder = cleanText(req.query.folderId, 80) || undefined;
      const imported = importPptxDeck(db, {
        pptxBuffer: isBinary ? (req.body as Buffer) : undefined,
        pptxBase64: isBinary ? undefined : body.pptxBase64,
        title: (isBinary ? undefined : body.title) ?? queryTitle,
        folderId: (isBinary ? undefined : body.folderId) ?? queryFolder,
      });
      res.status(201).json({
        ok: true,
        id: imported.id,
        item: imported.item,
        deck: imported.deck,
        warnings: imported.warnings,
        bytes: imported.bytes,
        stats: imported.stats,
        revision: imported.revision,
      });
    });
  });

  // ------------------------------------------------------------------ 详情/更新
  router.get(`${base}/:id`, (req, res) => {
    run(fail, res, () => {
      const detail = getDeckDetail(db, req.params.id);
      res.json({ ok: true, item: detail.item, deck: detail.deck });
    });
  });

  router.patch(`${base}/:id`, (req, res) => {
    run(fail, res, () => {
      const body = objectBody(req.body);
      const updated = updateDeck(
        db,
        req.params.id,
        {
          title: body.title,
          folderId: body.folderId,
          icon: body.icon,
          starred: body.starred,
          theme: body.theme,
          size: body.size,
          deck: body.deck,
          content: body.content,
        },
        readExpectedRevision(req),
      );
      res.json({ ok: true, item: updated.item, deck: updated.deck, revision: updated.revision });
    });
  });

  router.delete(`${base}/:id`, (req, res) => {
    run(fail, res, () => {
      const result = deleteDeck(db, req.params.id, parseForce(req.query.force), readExpectedRevision(req));
      res.json({ ok: true, ...result });
    });
  });

  router.post(`${base}/:id/trash`, (req, res) => {
    run(fail, res, () => {
      const item = trashDeck(db, req.params.id, readExpectedRevision(req));
      res.json({ ok: true, item, trashed: true, revision: item.revision });
    });
  });

  router.post(`${base}/:id/restore`, (req, res) => {
    run(fail, res, () => {
      const restored = restoreDeck(db, req.params.id, readExpectedRevision(req));
      res.json({ ok: true, item: restored.item, revision: restored.revision });
    });
  });

  router.post(`${base}/:id/duplicate`, (req, res) => {
    run(fail, res, () => {
      const copy = duplicateDeck(db, req.params.id, readExpectedRevision(req));
      res.status(201).json({ ok: true, id: copy.id, item: copy.item, deck: copy.deck, revision: copy.revision });
    });
  });

  // -------------------------------------------------------------------- 幻灯片
  router.post(`${base}/:id/slides`, (req, res) => {
    run(fail, res, () => {
      const body = objectBody(req.body);
      const added = addSlide(db, req.params.id, body, readExpectedRevision(req));
      res.status(201).json({ ok: true, slide: added.slide, index: added.index, item: added.item, deck: added.deck, revision: added.revision });
    });
  });

  router.post(`${base}/:id/slides/reorder`, (req, res) => {
    run(fail, res, () => {
      const reordered = reorderSlides(db, req.params.id, objectBody(req.body).order, readExpectedRevision(req));
      res.json({ ok: true, item: reordered.item, deck: reordered.deck, revision: reordered.revision });
    });
  });

  router.post(`${base}/:id/slides/:sid/duplicate`, (req, res) => {
    run(fail, res, () => {
      const copy = duplicateSlide(db, req.params.id, req.params.sid, readExpectedRevision(req));
      res.status(201).json({ ok: true, slide: copy.slide, index: copy.index, item: copy.item, deck: copy.deck, revision: copy.revision });
    });
  });

  router.patch(`${base}/:id/slides/:sid`, (req, res) => {
    run(fail, res, () => {
      const updated = updateSlide(db, req.params.id, req.params.sid, objectBody(req.body), readExpectedRevision(req));
      res.json({
        ok: true,
        slide: updated.slide,
        index: updated.index,
        item: updated.item,
        deck: updated.deck,
        revision: updated.revision,
      });
    });
  });

  router.delete(`${base}/:id/slides/:sid`, (req, res) => {
    run(fail, res, () => {
      const result = deleteSlide(db, req.params.id, req.params.sid, readExpectedRevision(req));
      res.json({ ok: true, ...result });
    });
  });

  // --------------------------------------------------- 母版 / 布局默认样式（Round 6）
  // PATCH 支持局部合并 background / titleStyle / bodyStyle / accentColor，字段 null 清除；
  // DELETE 重置该内置版式的全部布局样式。写操作同样支持 expectedRevision。
  //
  // Batch 15：POST 创建自定义版式（从 base 克隆样式 / 占位符）；PATCH 支持 `custom:<slug>`
  // （只能改 titleStyle / bodyStyle / placeholders / footerText）；DELETE 对自定义版式表示
  // **删除版式**（使用它的页面回退 base），对内置版式仍是「重置母版样式」。
  router.post(`${base}/:id/layouts`, (req, res) => {
    run(fail, res, () => {
      const body = objectBody(req.body);
      const created = createCustomLayout(
        db,
        req.params.id,
        { key: body.key, name: body.name, base: body.base },
        readExpectedRevision(req),
      );
      res.status(201).json({
        ok: true,
        layoutId: created.layoutId,
        customLayout: created.customLayout,
        layoutSummary: created.layoutSummary,
        item: created.item,
        deck: created.deck,
        revision: created.revision,
      });
    });
  });

  router.patch(`${base}/:id/layouts/:layoutId`, (req, res) => {
    run(fail, res, () => {
      const updated = updateLayout(db, req.params.id, req.params.layoutId, objectBody(req.body), readExpectedRevision(req));
      res.json({
        ok: true,
        layoutId: updated.layoutId,
        layout: updated.layout ?? null,
        ...(updated.customLayout ? { customLayout: updated.customLayout } : {}),
        ...(updated.baseLayout ? { baseLayout: updated.baseLayout } : {}),
        layoutSummary: updated.layoutSummary,
        item: updated.item,
        deck: updated.deck,
        revision: updated.revision,
      });
    });
  });

  router.delete(`${base}/:id/layouts/:layoutId`, (req, res) => {
    run(fail, res, () => {
      const rawKey = String(req.params.layoutId ?? "");
      // `custom:*` = 删除自定义版式（页面回退 base）；内置版式 = 重置母版样式（Round 6 行为）。
      if (rawKey.trim().toLowerCase().startsWith("custom:")) {
        const deleted = deleteCustomLayout(db, req.params.id, rawKey, readExpectedRevision(req));
        res.json({
          ok: true,
          layoutId: deleted.layoutId,
          deleted: true,
          name: deleted.name,
          baseLayout: deleted.base,
          fallbackSlideIds: deleted.fallbackSlideIds,
          layout: null,
          layoutSummary: "已删除自定义版式",
          item: deleted.item,
          deck: deleted.deck,
          revision: deleted.revision,
        });
        return;
      }
      const updated = resetLayout(db, req.params.id, req.params.layoutId, readExpectedRevision(req));
      res.json({
        ok: true,
        layoutId: updated.layoutId,
        layout: null,
        layoutSummary: updated.layoutSummary,
        item: updated.item,
        deck: updated.deck,
        revision: updated.revision,
      });
    });
  });

  // ---------------------------------------------------------------------- 元素
  router.post(`${base}/:id/slides/:sid/elements`, (req, res) => {
    run(fail, res, () => {
      const added = addElements(db, req.params.id, req.params.sid, req.body, readExpectedRevision(req));
      res.status(201).json({ ok: true, ...added });
    });
  });

  router.patch(`${base}/:id/slides/:sid/elements/:eid`, (req, res) => {
    run(fail, res, () => {
      const updated = updateElement(db, req.params.id, req.params.sid, req.params.eid, req.body, readExpectedRevision(req));
      res.json({ ok: true, ...updated });
    });
  });

  router.delete(`${base}/:id/slides/:sid/elements/:eid`, (req, res) => {
    run(fail, res, () => {
      const result = deleteElement(db, req.params.id, req.params.sid, req.params.eid, readExpectedRevision(req));
      res.json({ ok: true, ...result });
    });
  });

  // ------------------------------------------------------------- 元素入场动画（Round 4）
  // 专用便捷端点：`POST …/elements/:eid/animation` 设置，`DELETE …/animation` 清除。
  // body 既可以是动画对象本身（{type,direction,durationMs,delayMs,order,startMode}），
  // 也可以是 `{animation: {...}|null}`；两者都走服务层同一个严格校验 + 事务。
  router.post(`${base}/:id/slides/:sid/elements/:eid/animation`, (req, res) => {
    run(fail, res, () => {
      const body = objectBody(req.body);
      if (body.animation === undefined && body.type === undefined) {
        fail(res, 400, "bad_animation", "缺少动画参数：传 {animation:{type,…}} 或 {type,…}；清除请用 DELETE");
        return;
      }
      const input = body.animation !== undefined ? body.animation : body;
      const updated = setElementAnimation(db, req.params.id, req.params.sid, req.params.eid, input, readExpectedRevision(req));
      res.json({
        ok: true,
        element: updated.element,
        animation: updated.animation ?? null,
        animationSummary: animationSummary(updated.animation),
        item: updated.item,
        deck: updated.deck,
        slideId: updated.slideId,
        revision: updated.revision,
      });
    });
  });

  router.delete(`${base}/:id/slides/:sid/elements/:eid/animation`, (req, res) => {
    run(fail, res, () => {
      const updated = clearElementAnimation(db, req.params.id, req.params.sid, req.params.eid, readExpectedRevision(req));
      res.json({
        ok: true,
        element: updated.element,
        animation: null,
        animationSummary: animationSummary(undefined),
        item: updated.item,
        deck: updated.deck,
        slideId: updated.slideId,
        revision: updated.revision,
      });
    });
  });

  // ------------------------------------------------------------- 组合 / 取消组合
  router.post(`${base}/:id/slides/:sid/elements/group`, (req, res) => {
    run(fail, res, () => {
      const body = objectBody(req.body);
      const grouped = groupElements(db, req.params.id, req.params.sid, body.elementIds ?? body.ids, readExpectedRevision(req));
      res.status(201).json({
        ok: true,
        group: grouped.group,
        item: grouped.item,
        deck: grouped.deck,
        slideId: grouped.slideId,
        revision: grouped.revision,
      });
    });
  });

  router.post(`${base}/:id/slides/:sid/elements/ungroup`, (req, res) => {
    run(fail, res, () => {
      const body = objectBody(req.body);
      const ungrouped = ungroupElements(db, req.params.id, req.params.sid, body.groupId, readExpectedRevision(req));
      res.json({
        ok: true,
        elements: ungrouped.elements,
        item: ungrouped.item,
        deck: ungrouped.deck,
        slideId: ungrouped.slideId,
        revision: ungrouped.revision,
      });
    });
  });

  // -------------------------------------------------------- 文本替换（继续）
  router.post(`${base}/:id/replace-text`, (req, res) => {
    run(fail, res, () => {
      const body = objectBody(req.body);
      const result = replaceText(db, req.params.id, { find: body.find, replace: body.replace }, readExpectedRevision(req));
      res.json({ ok: true, replaced: result.replaced, item: result.item, deck: result.deck, revision: result.revision });
    });
  });

  // ---------------------------------------------------------- 评论线程（Batch 6）
  // 评论是独立表：不写 deck、不推进 revision，因此不接收 expectedRevision。
  // GET 支持 `?slideId=`（只看某页）与 `?resolved=0|1`（只看未解决/已解决线程）。
  router.get(`${base}/:id/comments`, (req, res) => {
    run(fail, res, () => {
      const resolvedRaw = req.query.resolved;
      const resolved =
        resolvedRaw === undefined || String(resolvedRaw).trim() === "" ? undefined : boolQuery(resolvedRaw, false);
      const listed = listSlideComments(db, req.params.id, { slideId: req.query.slideId, resolved });
      res.json({ ok: true, ...listed });
    });
  });

  router.post(`${base}/:id/comments`, (req, res) => {
    run(fail, res, () => {
      const body = objectBody(req.body);
      // Batch 13：评论 / 回复都可带图片附件（≤4 张）；带 store 时按真实文件校验，
      // data URL 会先落盘到共享 office-uploads 再规范化成本地 URL。
      const created = addSlideComment(
        db,
        req.params.id,
        {
          slideId: body.slideId,
          elementId: body.elementId,
          body: body.body,
          parentId: body.parentId,
          author: body.author,
          attachments: body.attachments,
        },
        store,
      );
      res.status(201).json({ ok: true, comment: created.comment, threadId: created.threadId });
    });
  });

  router.patch(`${base}/:id/comments/:commentId`, (req, res) => {
    run(fail, res, () => {
      const updated = updateSlideComment(db, req.params.id, req.params.commentId, {
        resolved: objectBody(req.body).resolved,
      });
      res.json({ ok: true, comment: updated.comment });
    });
  });

  router.delete(`${base}/:id/comments/:commentId`, (req, res) => {
    run(fail, res, () => {
      const deleted = deleteSlideComment(db, req.params.id, req.params.commentId);
      res.json({ ok: true, ...deleted });
    });
  });

  // ------------------------------------------------------- AI 演示助手（Batch 8）
  // POST /api/office/slides/:id/ai
  // body {action, slideId?, topic?, pages?, maxPages?, instruction?}
  // - 只读：不写 deck、不推进 revision（AI 结果由前端确认后再追加页面/填入备注）；
  // - outline 返回结构化 slides（服务端容错解析）+ 可读 text；
  // - 未配置模型 / 非法动作 / 非法页 → 400；上游失败 / 超时 / 畸形输出 → 502。
  router.post(`${base}/:id/ai`, async (req, res) => {
    try {
      const detail = getDeckDetail(db, req.params.id);
      const body = objectBody(req.body);
      const action = normalizeSlidesAiAction(body.action);
      if (!action) {
        fail(
          res,
          400,
          "ai_bad_action",
          `未知的 AI 动作「${cleanText(body.action, 40) || "空"}」，支持：生成大纲 / 演讲备注 / 设计建议 / 整稿摘要。`,
        );
        return;
      }
      const requestedSlideId = cleanText(body.slideId, 80);
      let slideIndex = 0;
      if (requestedSlideId) {
        const index = detail.deck.slides.findIndex((slide) => slide.id === requestedSlideId);
        if (index < 0) {
          fail(res, 400, "ai_bad_slide", "当前页不存在或已被删除：请刷新演示后再试。");
          return;
        }
        slideIndex = index;
      }
      const result = await runSlidesAi(store, {
        action,
        deckTitle: detail.item.title,
        topic: body.topic,
        pages: body.pages,
        maxPages: body.maxPages,
        instruction: body.instruction,
        slide: slideContextForAi(detail.deck, slideIndex),
        slides: deckSlidesForAi(detail.deck),
      });
      if (!result.ok) {
        const status =
          result.code === "ai_bad_output" || result.code === "ai_failed" || result.code === "ai_timeout" ? 502 : 400;
        fail(res, status, result.code, result.error);
        return;
      }
      res.json({
        ok: true,
        action: result.action,
        text: result.text,
        model: result.model,
        ...(result.slides ? { slides: result.slides } : {}),
        slideId: detail.deck.slides[slideIndex]?.id,
      });
    } catch (error) {
      if (error instanceof SlidesError) {
        fail(res, error.status, error.code, error.message);
        return;
      }
      fail(res, 500, "slides_error", `演示 AI 生成失败：${error instanceof Error ? error.message : String(error)}`);
    }
  });

  router.get(`${base}/:id/export`, async (req, res) => {
    try {
      const format = cleanText(req.query.format, 20).toLowerCase() || "pptx";
      if (format !== "pptx" && format !== "html") {
        return fail(res, 400, "bad_format", "format 只支持 pptx 或 html");
      }
      const detail = getDeckDetail(db, req.params.id);
      // Batch 5：PPTX 默认写入切换/动画/分节；`?animations=0` / `?sections=0` 可关闭后处理。
      const includeAnimations = boolQuery(req.query.animations, true);
      const includeSections = boolQuery(req.query.sections, true);
      // Batch 11：HTML 默认跳过隐藏页；`includeHidden=1` 可包含并标记隐藏页
      // （PPTX 始终包含隐藏页，用 `<p:sld show="0">` 表达隐藏语义）。
      const includeHidden = boolQuery(req.query.includeHidden, false);
      // Batch 16：打印主题（HTML 的「打印」按钮遵守该主题）；非法值校验后回退 color，
      // 不会让导出失败；规范化结果通过 `x-office-print-theme` 响应头回给前端。
      const printOptions = validatePrintOptions({ theme: req.query.printTheme });
      const filename = exportFileName(detail.item.title, format);
      const ascii = filename.replace(/[^\x20-\x7E]/g, "_");
      // Batch 2：导出时被降级的项（组合图 → 柱状图、组合动画无法写入等）通过响应头返回；
      // Batch 5 起后处理产生的动态警告（部分动画跳过 / 后处理回退）也合并进来。
      const warnings: string[] = format === "pptx" ? collectPptxWarnings(detail.deck) : [];
      const body =
        format === "pptx"
          ? await buildPptx(detail.deck, detail.item.title, { warnings, includeAnimations, includeSections })
          : Buffer.from(
              buildHtml(detail.deck, detail.item.title, { includeHidden, printTheme: printOptions.options.theme }),
              "utf8",
            );
      res.setHeader("Content-Type", format === "pptx" ? PPTX_MIME : HTML_MIME);
      if (format === "html") res.setHeader("x-office-print-theme", printOptions.options.theme);
      // 中文文件名不能直接放进 filename= 槽位：ASCII fallback + RFC 5987 各取所需。
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      );
      const uniqueWarnings = [...new Set(warnings)];
      if (uniqueWarnings.length) {
        res.setHeader("x-office-warnings", encodeURIComponent(uniqueWarnings.join("；")));
        res.setHeader("x-office-warning-count", String(uniqueWarnings.length));
      }
      res.setHeader("Content-Length", String(body.length));
      res.status(200).end(body);
    } catch (error) {
      if (error instanceof SlidesError) {
        fail(res, error.status, error.code, error.message);
        return;
      }
      fail(res, 500, "export_failed", `导出失败：${error instanceof Error ? error.message : String(error)}`);
    }
  });
}
