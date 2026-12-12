/**
 * 在线表格 — HTTP 路由（`/api/office/sheets`）。
 *
 * 严格对齐 docs/office-suite/API.md §2.2。所有错误都走共享的
 * `{ ok:false, code, error }` 形状，error 是中文、可操作的提示；下载接口使用
 * RFC 5987 的 `filename*=UTF-8''…` + ASCII fallback，中文文件名在浏览器里
 * 保持可读、在普通 HTTP 客户端里也能解析。
 */
import type express from "express";
import type { OfficeRouteContext } from "../types.js";
import { isRevisionConflict, readExpectedRevision } from "../revision.js";
import { boolValue, intValue, objectBody } from "../util.js";
import { readUploadedImageDataUrl } from "../docs/uploads.js";
import {
  exportWorkbookFile,
  importCsvSheets,
  importXlsxSheets,
  isSheetExportFormat,
} from "./export.js";
import * as sheets from "./service.js";
import {
  MAX_AI_MATRIX_COLS,
  MAX_AI_MATRIX_ROWS,
  matrixFromRangeCells,
  normalizeSheetsAiAction,
  runSheetsAi,
} from "./ai.js";
import { auditFormulas } from "./validate.js";

type Fail = OfficeRouteContext["fail"];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function respond(
  res: express.Response,
  fail: Fail,
  handler: () => unknown | Promise<unknown>,
  status = 200,
): Promise<void> {
  try {
    const payload = await handler();
    const body =
      payload && typeof payload === "object" && !Array.isArray(payload)
        ? { ok: true, ...(payload as Record<string, unknown>) }
        : { ok: true, data: payload };
    res.status(status).json(body);
  } catch (error) {
    if (isRevisionConflict(error)) {
      // 乐观并发冲突：客户端带过期的 expectedRevision。返回 409 + 当前 revision，
      // 让前端刷新工作簿后基于新版本重写（不要用旧版本覆盖别人刚写入的内容）。
      res.status(409).json({
        ok: false,
        code: "revision_conflict",
        error: error.message,
        revision: error.actual,
      });
      return;
    }
    if (sheets.isSheetsError(error)) {
      fail(res, error.status, error.code, error.message);
      return;
    }
    fail(res, 500, "sheets_internal", `表格操作失败：${errorMessage(error)}`);
  }
}

function queryText(value: unknown, max = 200): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function requireOp(value: unknown): "insert" | "delete" {
  if (value === "insert" || value === "delete") return value;
  throw new sheets.SheetsError(400, "bad_request", "op 必须是 insert 或 delete");
}

export function registerSheetRoutes(router: express.Router, { db, store, fail }: OfficeRouteContext): void {
  const base = "/api/office/sheets";
  /** 导出时把本地上传图片解析成 data URL（XLSX 浮动图片写入用）。 */
  const resolveExportImage = (url: string): string | undefined => readUploadedImageDataUrl(store, url)?.dataUrl;

  // Batch 5：密码保护的写请求可带 `X-Sheet-Unlock: <token>`（unlock 端点签发，10 分钟有效）。
  // 校验通过后授予该工作表的会话解锁窗口，后续写操作在有效期内不再要求密码。
  router.use((req, _res, next) => {
    const token = req.header("x-sheet-unlock");
    if (!token) {
      next();
      return;
    }
    const match = /\/api\/office\/sheets\/[^/]+\/(?:tabs|sheets)\/([^/?#]+)/.exec(req.originalUrl ?? req.url ?? "");
    if (match) {
      try {
        sheets.verifyUnlockToken(decodeURIComponent(match[1]), token);
      } catch {
        // token 无效/过期：交给具体写入口按保护规则返回 403，不在这里中断。
      }
    }
    next();
  });

  // -------------------------------------------------------------- workbook CRUD
  router.get(base, (req, res) => {
    const items = sheets.listSheets(db, {
      trashed: queryText(req.query.trashed, 10) === "1" || queryText(req.query.trashed, 10) === "true",
      folderId: queryText(req.query.folder, 80) || undefined,
      starred: queryText(req.query.starred, 10) === "1" || queryText(req.query.starred, 10) === "true",
      query: queryText(req.query.q, 100) || undefined,
      limit: intValue(req.query.limit, 200, 1, 200),
    });
    res.json({ ok: true, items, trashed: queryText(req.query.trashed, 10) === "1" });
  });

  router.post(base, (req, res) => {
    void respond(res, fail, () => {
      const item = sheets.createSheet(db, objectBody(req.body));
      return { id: item.id, item, revision: item.revision };
    }, 201);
  });

  router.post(`${base}/import`, (req, res) => {
    void respond(res, fail, async () => {
      const body = objectBody(req.body);
      const csv = typeof body.csv === "string" ? body.csv : "";
      const xlsxBase64 = typeof body.xlsxBase64 === "string" ? body.xlsxBase64 : "";
      if (csv && xlsxBase64) {
        throw new sheets.SheetsError(400, "bad_request", "csv 与 xlsxBase64 只能提供一个");
      }
      if (!csv && !xlsxBase64) {
        throw new sheets.SheetsError(400, "bad_request", "缺少 csv 或 xlsxBase64");
      }
      const sheetName = queryText(body.sheetName, 60) || undefined;
      const imported = csv
        ? importCsvSheets(csv, sheetName)
        : await importXlsxSheets(xlsxBase64, sheetName);
      const item = sheets.createWorkbookFromSheets(
        db,
        { title: body.title, folderId: body.folderId },
        imported,
      );
      // Batch 4：XLSX 里无法保真的内容（图表/图片/条件格式/数据验证…）以中文 warnings 返回，
      // 导入本身不因此失败；已保留的样式/列宽/合并/冻结/公式见 docs/office-suite/sheets.md。
      const warnings = imported.flatMap((sheet) => sheet.warnings ?? []);
      return { id: item.id, item, revision: item.revision, sheets: imported.length, warnings };
    }, 201);
  });

  router.get(`${base}/:id`, (req, res) => {
    void respond(res, fail, () => {
      const payload = sheets.readWorkbook(db, req.params.id, {
        sheetRef: queryText(req.query.sheet, 80) || undefined,
        rangeText: queryText(req.query.range, 100) || undefined,
      });
      return payload;
    });
  });

  router.patch(`${base}/:id`, (req, res) => {
    void respond(res, fail, () => {
      const body = objectBody(req.body);
      const expected = readExpectedRevision(req);
      if (!sheets.getSheetRow(db, req.params.id)) {
        throw new sheets.SheetsError(404, "not_found", "表格不存在");
      }
      if (body.content !== undefined) {
        // 整本工作簿保存（自动保存/撤销重做）：内容与 revision 在同一事务里写入。
        // Batch 2：保护生效时自动保存会逐格校验（unlockProtection 可显式绕过）。
        return sheets.updateWorkbookContent(db, req.params.id, body.content, expected, {
          unlockProtection: boolValue(body.unlockProtection),
        });
      }
      const item = sheets.updateSheetMeta(db, req.params.id, body, expected);
      return { item, revision: item.revision };
    });
  });

  router.post(`${base}/:id/restore`, (req, res) => {
    void respond(res, fail, () => {
      const item = sheets.restoreSheet(db, req.params.id, readExpectedRevision(req));
      return { item, revision: item.revision };
    });
  });

  router.post(`${base}/:id/duplicate`, (req, res) => {
    // duplicate 不修改原表（副本从 revision=1 开始），因此不接受 expectedRevision。
    void respond(res, fail, () => {
      const item = sheets.duplicateSheet(db, req.params.id);
      return { item, revision: item.revision };
    }, 201);
  });

  router.delete(`${base}/:id`, (req, res) => {
    void respond(res, fail, () => {
      const force = boolValue(req.query.force) || req.query.force === "1";
      return sheets.deleteSheet(db, req.params.id, force, readExpectedRevision(req));
    });
  });

  // ----------------------------------------------------- history versions（Batch 3）
  // 历史版本保存在 sheets 模块自己的 office_sheet_versions 表：列表 / 手动存版 /
  // 预览 / 恢复。恢复是写操作（revision+1），支持 expectedRevision。
  router.get(`${base}/:id/versions`, (req, res) => {
    void respond(res, fail, () => sheets.listVersions(db, req.params.id));
  });

  router.post(`${base}/:id/versions`, (req, res) => {
    void respond(
      res,
      fail,
      () => {
        const body = objectBody(req.body);
        return sheets.createVersion(db, req.params.id, { label: body.label }, readExpectedRevision(req));
      },
      201,
    );
  });

  router.get(`${base}/:id/versions/:versionId`, (req, res) => {
    void respond(res, fail, () => sheets.previewVersion(db, req.params.id, req.params.versionId));
  });

  router.post(`${base}/:id/versions/:versionId/restore`, (req, res) => {
    void respond(res, fail, () => {
      const result = sheets.restoreVersion(db, req.params.id, req.params.versionId, readExpectedRevision(req));
      return { restored: true, ...result };
    });
  });

  // ------------------------------------------------------ formula audit（Batch 3）
  router.get(`${base}/:id/validate`, (req, res) => {
    void respond(res, fail, () => auditFormulas(db, req.params.id));
  });

  // -------------------------------------------------------------- sheet ranges
  router.get(`${base}/:id/sheets/:sheetId/range`, (req, res) => {
    void respond(res, fail, () => {
      const range = queryText(req.query.range, 100);
      if (!range) throw new sheets.SheetsError(400, "invalid_range", "缺少 range 参数（示例：A1:D20）");
      return sheets.readRange(db, req.params.id, req.params.sheetId, range);
    });
  });

  router.post(`${base}/:id/sheets/:sheetId/values`, (req, res) => {
    void respond(res, fail, () =>
      sheets.writeValues(db, req.params.id, req.params.sheetId, objectBody(req.body), readExpectedRevision(req)),
    );
  });

  router.post(`${base}/:id/sheets/:sheetId/formulas`, (req, res) => {
    void respond(res, fail, () =>
      sheets.writeFormulas(db, req.params.id, req.params.sheetId, objectBody(req.body), readExpectedRevision(req)),
    );
  });

  router.post(`${base}/:id/sheets/:sheetId/format`, (req, res) => {
    void respond(res, fail, () =>
      sheets.formatRangeOp(db, req.params.id, req.params.sheetId, objectBody(req.body), readExpectedRevision(req)),
    );
  });

  router.post(`${base}/:id/sheets/:sheetId/rows`, (req, res) => {
    void respond(res, fail, () => {
      const body = objectBody(req.body);
      return sheets.insertDeleteRows(
        db,
        req.params.id,
        req.params.sheetId,
        { ...body, op: requireOp(body.op) },
        readExpectedRevision(req),
      );
    });
  });

  router.post(`${base}/:id/sheets/:sheetId/cols`, (req, res) => {
    void respond(res, fail, () => {
      const body = objectBody(req.body);
      return sheets.insertDeleteCols(
        db,
        req.params.id,
        req.params.sheetId,
        { ...body, op: requireOp(body.op) },
        readExpectedRevision(req),
      );
    });
  });

  router.post(`${base}/:id/sheets/:sheetId/merge`, (req, res) => {
    void respond(res, fail, () => {
      const body = objectBody(req.body);
      if (typeof body.merge !== "boolean") {
        throw new sheets.SheetsError(400, "bad_request", "merge 必须是布尔值（true 合并 / false 取消合并）");
      }
      return sheets.mergeCellsOp(db, req.params.id, req.params.sheetId, body, readExpectedRevision(req));
    });
  });

  router.post(`${base}/:id/sheets/:sheetId/sort`, (req, res) => {
    void respond(res, fail, () =>
      sheets.sortRangeOp(db, req.params.id, req.params.sheetId, objectBody(req.body), readExpectedRevision(req)),
    );
  });

  router.post(`${base}/:id/sheets/:sheetId/clear`, (req, res) => {
    void respond(res, fail, () =>
      sheets.clearRangeOp(db, req.params.id, req.params.sheetId, objectBody(req.body), readExpectedRevision(req)),
    );
  });

  // ------------------------------------------------- conditional formatting
  router.get(`${base}/:id/sheets/:sheetId/conditional-formats`, (req, res) => {
    void respond(res, fail, () => sheets.listConditionalFormats(db, req.params.id, req.params.sheetId));
  });

  router.post(`${base}/:id/sheets/:sheetId/conditional-formats`, (req, res) => {
    void respond(
      res,
      fail,
      () =>
        sheets.addConditionalFormat(
          db,
          req.params.id,
          req.params.sheetId,
          objectBody(req.body),
          readExpectedRevision(req),
        ),
      201,
    );
  });

  router.patch(`${base}/:id/sheets/:sheetId/conditional-formats/:cfId`, (req, res) => {
    void respond(res, fail, () =>
      sheets.updateConditionalFormat(
        db,
        req.params.id,
        req.params.sheetId,
        req.params.cfId,
        objectBody(req.body),
        readExpectedRevision(req),
      ),
    );
  });

  router.delete(`${base}/:id/sheets/:sheetId/conditional-formats/:cfId`, (req, res) => {
    void respond(res, fail, () =>
      sheets.deleteConditionalFormat(
        db,
        req.params.id,
        req.params.sheetId,
        req.params.cfId,
        readExpectedRevision(req),
      ),
    );
  });

  // Batch 12：批量应用条件格式建议（AI / 确定性规则 / 手工传入，≤10 条）。
  // body {rules:[{range, rule:{type,…}, reason?}], expectedRevision?, unlockProtection?}
  // - 每条建议 = 一个条件格式组；一次写入、一次 revision+1；
  // - 非法建议跳过（skipped），全部非法 400；超过 10 条 400；
  // - 受保护工作表按每个应用区域做 range 保护校验（structure 不阻挡）。
  router.post(`${base}/:id/sheets/:sheetId/conditional-formats/apply`, (req, res) => {
    void respond(
      res,
      fail,
      () =>
        sheets.applyConditionalFormatSuggestions(
          db,
          req.params.id,
          req.params.sheetId,
          objectBody(req.body),
          readExpectedRevision(req),
        ),
      201,
    );
  });

  // ----------------------------------------------------------- sparklines
  // Batch 1：单元格内迷你图的 CRUD（列出 / 新建或更新 / 删除）。
  router.get(`${base}/:id/sheets/:sheetId/sparklines`, (req, res) => {
    void respond(res, fail, () => sheets.listSparklines(db, req.params.id, req.params.sheetId));
  });

  router.post(`${base}/:id/sheets/:sheetId/sparklines`, (req, res) => {
    void respond(
      res,
      fail,
      () =>
        sheets.setSparkline(
          db,
          req.params.id,
          req.params.sheetId,
          objectBody(req.body),
          readExpectedRevision(req),
        ),
      201,
    );
  });

  router.delete(`${base}/:id/sheets/:sheetId/sparklines/:sparklineId`, (req, res) => {
    void respond(res, fail, () =>
      sheets.deleteSparkline(
        db,
        req.params.id,
        req.params.sheetId,
        req.params.sparklineId,
        readExpectedRevision(req),
      ),
    );
  });

  // --------------------------------------------------------- filter views
  // Batch 1：命名筛选视图。应用视图只记录 activeFilterViewId，不改动 sheet.filter。
  router.get(`${base}/:id/sheets/:sheetId/filter-views`, (req, res) => {
    void respond(res, fail, () => sheets.listFilterViews(db, req.params.id, req.params.sheetId));
  });

  router.post(`${base}/:id/sheets/:sheetId/filter-views`, (req, res) => {
    void respond(
      res,
      fail,
      () =>
        sheets.createFilterView(
          db,
          req.params.id,
          req.params.sheetId,
          objectBody(req.body),
          readExpectedRevision(req),
        ),
      201,
    );
  });

  router.patch(`${base}/:id/sheets/:sheetId/filter-views/:viewId`, (req, res) => {
    void respond(res, fail, () =>
      sheets.updateFilterView(
        db,
        req.params.id,
        req.params.sheetId,
        req.params.viewId,
        objectBody(req.body),
        readExpectedRevision(req),
      ),
    );
  });

  router.delete(`${base}/:id/sheets/:sheetId/filter-views/:viewId`, (req, res) => {
    void respond(res, fail, () =>
      sheets.deleteFilterView(
        db,
        req.params.id,
        req.params.sheetId,
        req.params.viewId,
        readExpectedRevision(req),
      ),
    );
  });

  router.post(`${base}/:id/sheets/:sheetId/filter-views/:viewId/apply`, (req, res) => {
    void respond(res, fail, () =>
      sheets.applyFilterView(
        db,
        req.params.id,
        req.params.sheetId,
        req.params.viewId,
        readExpectedRevision(req),
      ),
    );
  });

  router.post(`${base}/:id/sheets/:sheetId/filter-views/clear`, (req, res) => {
    void respond(res, fail, () =>
      sheets.clearFilterView(db, req.params.id, req.params.sheetId, readExpectedRevision(req)),
    );
  });

  // ------------------------------------------------------ data validation
  router.get(`${base}/:id/sheets/:sheetId/validations`, (req, res) => {
    void respond(res, fail, () => sheets.listDataValidations(db, req.params.id, req.params.sheetId));
  });

  router.post(`${base}/:id/sheets/:sheetId/validations`, (req, res) => {
    void respond(
      res,
      fail,
      () =>
        sheets.addDataValidation(
          db,
          req.params.id,
          req.params.sheetId,
          objectBody(req.body),
          readExpectedRevision(req),
        ),
      201,
    );
  });

  router.patch(`${base}/:id/sheets/:sheetId/validations/:validationId`, (req, res) => {
    void respond(res, fail, () =>
      sheets.updateDataValidation(
        db,
        req.params.id,
        req.params.sheetId,
        req.params.validationId,
        objectBody(req.body),
        readExpectedRevision(req),
      ),
    );
  });

  router.delete(`${base}/:id/sheets/:sheetId/validations/:validationId`, (req, res) => {
    void respond(res, fail, () =>
      sheets.deleteDataValidation(
        db,
        req.params.id,
        req.params.sheetId,
        req.params.validationId,
        readExpectedRevision(req),
      ),
    );
  });

  // ---------------------------------------------------------- cell notes
  router.get(`${base}/:id/sheets/:sheetId/notes`, (req, res) => {
    void respond(res, fail, () => sheets.listCellNotes(db, req.params.id, req.params.sheetId));
  });

  router.put(`${base}/:id/sheets/:sheetId/notes/:ref`, (req, res) => {
    void respond(res, fail, () =>
      sheets.setCellNote(
        db,
        req.params.id,
        req.params.sheetId,
        req.params.ref,
        objectBody(req.body),
        readExpectedRevision(req),
      ),
    );
  });

  router.delete(`${base}/:id/sheets/:sheetId/notes/:ref`, (req, res) => {
    void respond(res, fail, () =>
      sheets.deleteCellNote(db, req.params.id, req.params.sheetId, req.params.ref, readExpectedRevision(req)),
    );
  });

  // --------------------------------------------------- comment threads（Batch 6）
  // 评论独立成表：不写工作簿 JSON、不递增 revision；写请求仍校验 expectedRevision。
  router.get(`${base}/:id/comments`, (req, res) => {
    void respond(res, fail, () => {
      const resolvedRaw = queryText(req.query.resolved, 10).toLowerCase();
      const unresolvedRaw = queryText(req.query.unresolved, 10).toLowerCase();
      const unresolvedOnly =
        unresolvedRaw === "1" || unresolvedRaw === "true" || resolvedRaw === "0" || resolvedRaw === "false";
      const resolved = unresolvedOnly
        ? false
        : resolvedRaw === "1" || resolvedRaw === "true"
          ? true
          : undefined;
      return sheets.listSheetComments(db, req.params.id, {
        tabRef: queryText(req.query.tab, 80) || undefined,
        ref: queryText(req.query.ref, 100) || undefined,
        resolved,
      });
    });
  });

  router.post(`${base}/:id/comments`, (req, res) => {
    void respond(
      res,
      fail,
      // Batch 13：评论支持图片附件（data URL 会由服务层落盘），因此把 store 传下去。
      () => sheets.addSheetComment(db, req.params.id, objectBody(req.body), readExpectedRevision(req), store),
      201,
    );
  });

  router.patch(`${base}/:id/comments/:commentId`, (req, res) => {
    void respond(res, fail, () =>
      sheets.updateSheetComment(
        db,
        req.params.id,
        req.params.commentId,
        objectBody(req.body),
        readExpectedRevision(req),
      ),
    );
  });

  router.delete(`${base}/:id/comments/:commentId`, (req, res) => {
    void respond(res, fail, () =>
      sheets.deleteSheetComment(db, req.params.id, req.params.commentId, readExpectedRevision(req)),
    );
  });

  // -------------------------------------------------------------------- tabs
  router.post(`${base}/:id/tabs`, (req, res) => {
    void respond(res, fail, () => {
      const result = sheets.addTab(db, req.params.id, objectBody(req.body), readExpectedRevision(req));
      return {
        sheet: sheets.sheetSummary(result.sheet),
        sheets: result.workbook.sheets.map(sheets.sheetSummary),
        revision: result.revision,
      };
    }, 201);
  });

  router.patch(`${base}/:id/tabs/:sheetId`, (req, res) => {
    void respond(res, fail, () => {
      const body = objectBody(req.body);
      const sheet = sheets.updateTab(db, req.params.id, req.params.sheetId, body, readExpectedRevision(req));
      return { sheet: sheets.sheetSummary(sheet), revision: sheet.revision };
    });
  });

  // Batch 5：复制工作表（深拷贝内容与视图定义，重映射所有子元素 id）。
  router.post(`${base}/:id/tabs/:sheetId/copy`, (req, res) => {
    void respond(
      res,
      fail,
      () => {
        const body = objectBody(req.body);
        const result = sheets.copyTab(
          db,
          req.params.id,
          req.params.sheetId,
          { name: body.name, after: body.after, unlockProtection: body.unlockProtection },
          readExpectedRevision(req),
        );
        return {
          sheet: sheets.sheetSummary(result.sheet),
          sheets: result.workbook.sheets.map(sheets.sheetSummary),
          sourceSheetId: result.sourceSheetId,
          revision: result.revision,
        };
      },
      201,
    );
  });

  // Batch 5：密码保护解锁。校验成功返回一次性 token（写请求可放 `X-Sheet-Unlock` 头），
  // 同时授予该工作表 10 分钟的会话解锁窗口。
  router.post(`${base}/:id/tabs/:sheetId/unlock`, (req, res) => {
    void respond(res, fail, () => {
      const body = objectBody(req.body);
      return sheets.unlockSheet(db, req.params.id, req.params.sheetId, body.password);
    });
  });

  // Batch 5：保护状态（含当前会话是否已解锁；不返回密码哈希细节）。
  router.get(`${base}/:id/tabs/:sheetId/protection`, (req, res) => {
    void respond(res, fail, () => sheets.sheetProtectionStatus(db, req.params.id, req.params.sheetId));
  });

  // Batch 16：打印预览（只读）：按工作表打印设置估算分页，返回每页切片 / 重复标题 / 页码。
  router.get(`${base}/:id/print`, (req, res) => {
    void respond(res, fail, () =>
      sheets.getPrintPreview(
        db,
        req.params.id,
        queryText(req.query.sheetId, 80) || queryText(req.query.sheet, 80) || undefined,
      ),
    );
  });

  router.delete(`${base}/:id/tabs/:sheetId`, (req, res) => {
    void respond(res, fail, () =>
      sheets.deleteTab(db, req.params.id, req.params.sheetId, readExpectedRevision(req), {
        unlockProtection: boolValue(req.query.unlock) || req.query.unlock === "1",
      }),
    );
  });

  // ------------------------------------------------------- images（Batch 2）
  router.get(`${base}/:id/sheets/:sheetId/images`, (req, res) => {
    void respond(res, fail, () => sheets.listSheetImages(db, req.params.id, req.params.sheetId));
  });

  router.post(`${base}/:id/sheets/:sheetId/images/cells`, (req, res) => {
    void respond(
      res,
      fail,
      () =>
        sheets.setCellImage(
          db,
          req.params.id,
          req.params.sheetId,
          objectBody(req.body),
          readExpectedRevision(req),
        ),
      201,
    );
  });

  router.delete(`${base}/:id/sheets/:sheetId/images/cells/:imageId`, (req, res) => {
    void respond(res, fail, () =>
      sheets.deleteCellImage(
        db,
        req.params.id,
        req.params.sheetId,
        req.params.imageId,
        readExpectedRevision(req),
      ),
    );
  });

  router.post(`${base}/:id/sheets/:sheetId/images/floating`, (req, res) => {
    void respond(
      res,
      fail,
      () =>
        sheets.setFloatingImage(
          db,
          req.params.id,
          req.params.sheetId,
          objectBody(req.body),
          readExpectedRevision(req),
        ),
      201,
    );
  });

  router.patch(`${base}/:id/sheets/:sheetId/images/floating/:imageId`, (req, res) => {
    void respond(res, fail, () =>
      sheets.updateFloatingImage(
        db,
        req.params.id,
        req.params.sheetId,
        req.params.imageId,
        objectBody(req.body),
        readExpectedRevision(req),
      ),
    );
  });

  router.delete(`${base}/:id/sheets/:sheetId/images/floating/:imageId`, (req, res) => {
    void respond(res, fail, () =>
      sheets.deleteFloatingImage(
        db,
        req.params.id,
        req.params.sheetId,
        req.params.imageId,
        readExpectedRevision(req),
      ),
    );
  });

  // ------------------------------------------- data transform（Batch 2）
  router.post(`${base}/:id/sheets/:sheetId/transform`, (req, res) => {
    void respond(res, fail, () =>
      sheets.transformSheet(db, req.params.id, req.params.sheetId, objectBody(req.body), readExpectedRevision(req)),
    );
  });

  // ------------------------------------------------------------------ charts
  router.post(`${base}/:id/charts`, (req, res) => {
    void respond(res, fail, () => {
      const chart = sheets.addChart(db, req.params.id, objectBody(req.body), readExpectedRevision(req));
      return { chart, revision: chart.revision };
    }, 201);
  });

  router.patch(`${base}/:id/charts/:chartId`, (req, res) => {
    void respond(res, fail, () => {
      const chart = sheets.updateChart(
        db,
        req.params.id,
        req.params.chartId,
        objectBody(req.body),
        readExpectedRevision(req),
      );
      return { chart, revision: chart.revision };
    });
  });

  router.delete(`${base}/:id/charts/:chartId`, (req, res) => {
    void respond(res, fail, () =>
      sheets.deleteChart(db, req.params.id, req.params.chartId, readExpectedRevision(req)),
    );
  });

  // ------------------------------------------------------- AI assistant（Batch 7）
  // POST /api/office/sheets/:id/ai
  // body {action, sheetId?, range?, formula?, instruction?}
  // - 只读：不写工作簿、不推进 revision；
  // - 区域矩阵服务端从工作簿现算（≤500 行 × 20 列自动截断）；
  // - explainFormula 用 formula（也可带区域作为上下文）；其余动作用区域数据；
  // - 未配置模型 400 ai_unavailable，非法动作/区域/公式 400，上游失败/超时 502。
  router.post(`${base}/:id/ai`, (req, res) => {
    void respond(res, fail, async () => {
      const body = objectBody(req.body);
      const action = normalizeSheetsAiAction(body.action);
      if (!action) {
        throw new sheets.SheetsError(
          400,
          "ai_bad_action",
          `未知的 AI 动作「${queryText(body.action, 40) || "空"}」，支持：数据摘要 / 解释公式 / 生成公式 / 清洗建议 / 生成图表 / 条件格式建议。`,
        );
      }
      const sheetRef = queryText(body.sheetId, 80) || undefined;
      const rangeText = queryText(body.range, 200) || undefined;
      // 公式解释：允许只传 formula（不必读区域）；其余动作必须能读到数据区域。
      let matrix: string[][] = [];
      let sheetName = "";
      let range = "";
      let rangeRowCount = 0;
      let rangeColCount = 0;
      let sheetIdForContext = "";
      let sheetRowCount = 0;
      let sheetColCount = 0;
      let existingConditionalFormats: unknown;
      if (action === "explainFormula") {
        const formula = typeof body.formula === "string" ? body.formula.trim() : "";
        if (!formula) {
          throw new sheets.SheetsError(
            400,
            "ai_bad_formula",
            "公式不能为空：请先选中一个含公式的单元格，或粘贴要解释的公式（以 = 开头）。",
          );
        }
        if (rangeText || sheetRef) {
          const payload = sheets.readRangeForAi(db, req.params.id, { sheetId: sheetRef, range: rangeText });
          matrix = matrixFromRangeCells(payload.cells, payload.rowCount, payload.colCount);
          sheetName = payload.sheetName;
          range = payload.range;
          rangeRowCount = payload.rangeRowCount;
          rangeColCount = payload.rangeColCount;
          sheetRowCount = payload.rowCount;
          sheetColCount = payload.colCount;
          sheetIdForContext = payload.sheetId;
        }
      } else {
        const payload = sheets.readRangeForAi(db, req.params.id, { sheetId: sheetRef, range: rangeText });
        matrix = matrixFromRangeCells(payload.cells, payload.rowCount, payload.colCount);
        sheetName = payload.sheetName;
        range = payload.range;
        rangeRowCount = payload.rangeRowCount;
        rangeColCount = payload.rangeColCount;
        sheetRowCount = payload.rowCount;
        sheetColCount = payload.colCount;
        sheetIdForContext = payload.sheetId;
        // Batch 12：条件格式建议把现有规则作为上下文，避免重复建议。
        if (action === "suggestConditionalFormat" && sheetIdForContext) {
          existingConditionalFormats = sheets.listConditionalFormats(
            db,
            req.params.id,
            sheetIdForContext,
          ).conditionalFormats;
        }
      }
      const result = await runSheetsAi(store, {
        action,
        matrix,
        formula: body.formula,
        instruction: body.instruction,
        sheetName,
        range,
        existingConditionalFormats,
        sheetRowCount,
        sheetColCount,
      });
      if (!result.ok) {
        const status = result.code === "ai_failed" || result.code === "ai_timeout" ? 502 : 400;
        throw new sheets.SheetsError(status, result.code, result.error);
      }
      const payload = {
        action: result.action,
        text: result.text,
        model: result.model,
        sheetName,
        range,
        truncated: rangeRowCount > MAX_AI_MATRIX_ROWS || rangeColCount > MAX_AI_MATRIX_COLS,
      };
      // Batch 10：图表推荐返回结构化 {type,title,range,xAxis,yAxis}，前端据此调用
      // 既有图表创建端点；AI 不可用时服务端已回退到确定性推荐（仍返回 200）。
      if (result.action === "suggestChart") {
        return { ...payload, chart: result.chart, fromAi: result.fromAi, ...(result.note ? { note: result.note } : {}) };
      }
      // Batch 12：条件格式建议返回结构化 rules（前端预览后调用批量应用端点）。
      if (result.action === "suggestConditionalFormat") {
        return { ...payload, rules: result.rules, fromAi: result.fromAi, ...(result.note ? { note: result.note } : {}) };
      }
      return payload;
    });
  });

  // ------------------------------------------------------- deterministic clean（Batch 10）
  // POST /api/office/sheets/:id/clean
  // body {sheetId, range, percent?, unlockProtection?}
  // - 写入工作簿：range 保护校验 + expectedRevision 乐观并发；没有可清洗内容时不写库；
  // - 不调用模型（与 AI 的只读建议互补），返回 {cellsChanged, operations[], preview, revision}。
  router.post(`${base}/:id/clean`, (req, res) => {
    void respond(res, fail, () => {
      const body = objectBody(req.body);
      const sheetRef = queryText(body.sheetId, 80);
      if (!sheetRef) {
        throw new sheets.SheetsError(400, "bad_request", "缺少 sheetId（工作表 id 或名称）");
      }
      const rangeText = queryText(body.range, 200);
      if (!rangeText) {
        throw new sheets.SheetsError(400, "invalid_range", "缺少 range 参数（示例：A1:D20）");
      }
      return sheets.cleanRangeOp(
        db,
        req.params.id,
        sheetRef,
        { range: rangeText, percent: body.percent, unlockProtection: body.unlockProtection },
        readExpectedRevision(req),
      );
    });
  });

  // ------------------------------------------------------------- pivot tables
  router.get(`${base}/:id/pivot-tables`, (req, res) => {
    void respond(res, fail, () =>
      sheets.listPivotTables(db, req.params.id, queryText(req.query.sheet, 80) || undefined),
    );
  });

  router.post(`${base}/:id/pivot-tables`, (req, res) => {
    void respond(
      res,
      fail,
      () => sheets.createPivotTable(db, req.params.id, objectBody(req.body), readExpectedRevision(req)),
      201,
    );
  });

  router.patch(`${base}/:id/pivot-tables/:pid`, (req, res) => {
    void respond(res, fail, () =>
      sheets.updatePivotTable(
        db,
        req.params.id,
        req.params.pid,
        objectBody(req.body),
        readExpectedRevision(req),
      ),
    );
  });

  router.delete(`${base}/:id/pivot-tables/:pid`, (req, res) => {
    void respond(res, fail, () =>
      sheets.deletePivotTable(db, req.params.id, req.params.pid, readExpectedRevision(req)),
    );
  });

  router.get(`${base}/:id/pivot-tables/:pid/preview`, (req, res) => {
    void respond(res, fail, () => sheets.previewPivotTable(db, req.params.id, req.params.pid));
  });

  // Batch 13：刷新透视表（重算并返回 preview + refreshedAt；只读、不写工作簿）。
  // 可带 expectedRevision（body 或 if-match/x-office-revision 头）：过期 → 409，
  // 供面板「刷新」按钮在并发编辑后提示重新加载。
  router.post(`${base}/:id/pivot-tables/:pid/refresh`, (req, res) => {
    void respond(res, fail, () =>
      sheets.refreshPivotTable(db, req.params.id, req.params.pid, readExpectedRevision(req)),
    );
  });

  router.get(`${base}/:id/pivot-tables/:pid/export`, (req, res) => {
    const format = queryText(req.query.format, 20) || "csv";
    if (format !== "csv") {
      fail(
        res,
        400,
        "bad_format",
        "数据透视表结果只支持导出 CSV（format=csv）；整本工作簿 XLSX 导出会把透视表写成 Excel 原生透视表",
      );
      return;
    }
    try {
      const file = sheets.exportPivotCsv(db, req.params.id, req.params.pid);
      // 与工作簿导出一致：ASCII fallback + RFC 5987 中文文件名。
      const ascii = file.filename.replace(/[^\x20-\x7E]/g, "_");
      res.setHeader("Content-Type", file.mime);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
      );
      res.setHeader("Content-Length", String(file.buffer.length));
      res.status(200).end(file.buffer);
    } catch (error) {
      if (sheets.isSheetsError(error)) fail(res, error.status, error.code, error.message);
      else fail(res, 400, "export_failed", `导出失败：${errorMessage(error)}`);
    }
  });

  // -------------------------------------------------------------- find/replace
  // Batch 15：查找支持 regex / range / caseSensitive / wholeCell；非法正则 → 400。
  const queryFlag = (value: unknown): boolean => boolValue(value) || value === "1" || value === "true";
  router.get(`${base}/:id/find`, (req, res) => {
    void respond(res, fail, () =>
      sheets.findInWorkbook(db, req.params.id, req.query.q, {
        regex: queryFlag(req.query.regex),
        caseSensitive: queryFlag(req.query.caseSensitive ?? req.query.matchCase),
        wholeCell: queryFlag(req.query.wholeCell),
        range: queryText(req.query.range, 100) || undefined,
        sheetId: queryText(req.query.sheetId, 80) || undefined,
      }),
    );
  });

  router.post(`${base}/:id/replace`, (req, res) => {
    void respond(res, fail, () =>
      sheets.replaceInWorkbook(db, req.params.id, objectBody(req.body), readExpectedRevision(req)),
    );
  });

  // -------------------------------------------------------------------- export
  router.get(`${base}/:id/export`, (req, res) => {
    const format = queryText(req.query.format, 20) || "xlsx";
    if (!isSheetExportFormat(format)) {
      fail(res, 400, "bad_format", "不支持的导出格式（支持 xlsx / csv / tsv / html / json）");
      return;
    }
    try {
      const row = sheets.getSheetRow(db, req.params.id);
      if (!row) throw new sheets.SheetsError(404, "not_found", "表格不存在");
      const workbook = sheets.loadWorkbook(row);
      void exportWorkbookFile(workbook, {
        format,
        sheetRef: queryText(req.query.sheet, 80) || undefined,
        title: row.title,
        resolveImage: resolveExportImage,
      })
        .then((file) => {
          // 中文文件名不能直接放进 legacy filename 槽位：ASCII fallback + RFC 5987
          const ascii = file.filename.replace(/[^\x20-\x7E]/g, "_");
          res.setHeader("Content-Type", file.mime);
          res.setHeader(
            "Content-Disposition",
            `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
          );
          // 无法写入 XLSX 的内容（图表、筛选、非法规则等）通过响应头暴露给调用方：
          // 值必须是 ASCII，因此用 encodeURIComponent 编码 JSON，客户端 decode 即可。
          if (file.warnings?.length) {
            const sample = file.warnings.slice(0, 20);
            if (sample.length < file.warnings.length) {
              sample.push(`…另有 ${file.warnings.length - sample.length} 条警告未展开`);
            }
            const encoded = encodeURIComponent(JSON.stringify(sample));
            // 响应头有长度上限：极端多警告时只给条数，避免 Node 拒绝写头。
            res.setHeader(
              "X-Export-Warnings",
              encoded.length <= 7_000 ? encoded : encodeURIComponent(JSON.stringify([`${file.warnings.length} 条内容未写入 XLSX`])),
            );
          }
          res.setHeader("Content-Length", String(file.buffer.length));
          res.status(200).end(file.buffer);
        })
        .catch((error: unknown) => {
          if (sheets.isSheetsError(error)) fail(res, error.status, error.code, error.message);
          else fail(res, 400, "export_failed", `导出失败：${errorMessage(error)}`);
        });
    } catch (error) {
      if (sheets.isSheetsError(error)) fail(res, error.status, error.code, error.message);
      else fail(res, 400, "export_failed", `导出失败：${errorMessage(error)}`);
    }
  });
}
