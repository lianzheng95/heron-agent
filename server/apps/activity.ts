/**
 * Heron Office Suite — User Activity Perception & Session Coalescing Sensor.
 *
 * Mounted exclusively on the per-user Express `/api/office/**` HTTP router so that:
 *   1. Every user-initiated action in Online Docs, Online Sheets, Online Slides,
 *      Cloud Space Folders, Cross-App Trash, and Workbench->Office imports is
 *      captured automatically with zero per-endpoint boilerplate;
 *   2. Agent tool executions (`gateway.ts -> tools.ts -> service.ts` in-process)
 *      do NOT pass through HTTP routes, cleanly separating human work footprints
 *      from background/agent tool calls;
 *   3. Rapid autosaves (600–800ms debounce) coalesce into a single 30-minute
 *      rolling edit session per item (`coalesceWindowMs = 30 * 60_000`), tracking
 *      cumulative deltas (word count, cell count, slide count, touched headings/tabs)
 *      and updating renamed titles in-place without spamming duplicate rows;
 *   4. High-signal milestones (starring or substantive authoring) reinforce the
 *      user's 4-layer Memory RSI episodic layer for cross-session recall.
 */
import type express from "express";
import {
  recordActivity,
  type ActivityEntry,
  type ActivityKind,
  type RecordActivityResult,
} from "../activity-journal.js";
import { recordMemoryItem } from "../memory-rsi.js";
import type { Store } from "../store.js";
import type { OfficeDb } from "./db.js";
import type { OfficeAppId } from "./types.js";

const EDIT_SESSION_WINDOW_MS = 30 * 60_000;
const COMMENT_SESSION_WINDOW_MS = 15 * 60_000;
const MAX_FAST_PARSE_BYTES = 360_000;

interface ItemSnapshot {
  id: string;
  app: OfficeAppId;
  title: string;
  starred: boolean;
  trashed: boolean;
  revision: number;
  metric: number; // docs: words, sheets: non-empty cells, slides: slide count
  secondaryMetric: number; // docs: block count, sheets: sheet count, slides: element count
  labels: string[]; // docs: H1-H3 headings, sheets: tab names, slides: slide headings
  extraSummary?: string;
}

const TABLE_BY_APP: Record<OfficeAppId, string> = {
  docs: "office_docs",
  sheets: "office_sheets",
  slides: "office_slides",
};

const KIND_BY_APP: Record<OfficeAppId, ActivityKind> = {
  docs: "office_doc",
  sheets: "office_sheet",
  slides: "office_slide",
};

const SOURCE_BY_APP: Record<OfficeAppId, string> = {
  docs: "在线文档",
  sheets: "在线表格",
  slides: "在线演示",
};

const NOUN_BY_APP: Record<OfficeAppId, string> = {
  docs: "在线文档",
  sheets: "在线表格",
  slides: "在线演示",
};

function extractSpanText(spans: unknown): string {
  if (!Array.isArray(spans)) return "";
  let out = "";
  for (const span of spans) {
    if (span && typeof span === "object") {
      const s = span as Record<string, unknown>;
      if (typeof s.text === "string") out += s.text;
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

function summarizeDocJson(raw: string): { blockCount: number; headings: string[] } {
  if (!raw || raw.length > MAX_FAST_PARSE_BYTES) return { blockCount: 0, headings: [] };
  try {
    const parsed = JSON.parse(raw) as { blocks?: unknown[] };
    const blocks = Array.isArray(parsed?.blocks) ? parsed.blocks : [];
    const headings: string[] = [];
    let count = 0;
    const walk = (items: unknown[]) => {
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        count += 1;
        const b = item as Record<string, unknown>;
        if (b.type === "heading" && headings.length < 4) {
          const text = extractSpanText(b.spans).slice(0, 28);
          if (text) headings.push(text);
        }
        if (Array.isArray(b.children)) walk(b.children);
        if (Array.isArray(b.columns)) {
          for (const col of b.columns) {
            if (col && typeof col === "object" && Array.isArray((col as Record<string, unknown>).blocks)) {
              walk((col as Record<string, unknown>).blocks as unknown[]);
            }
          }
        }
      }
    };
    walk(blocks);
    return { blockCount: count, headings };
  } catch {
    return { blockCount: 0, headings: [] };
  }
}

function summarizeSheetJson(raw: string): {
  cellCount: number;
  sheetCount: number;
  sheetNames: string[];
  extraSummary?: string;
} {
  if (!raw || raw.length > MAX_FAST_PARSE_BYTES) {
    return { cellCount: 0, sheetCount: 1, sheetNames: [] };
  }
  try {
    const parsed = JSON.parse(raw) as {
      sheets?: Array<{
        name?: string;
        cells?: Record<string, { v?: unknown; f?: unknown }>;
        pivotTables?: unknown[];
      }>;
      charts?: unknown[];
    };
    const tabs = Array.isArray(parsed?.sheets) ? parsed.sheets : [];
    let cells = 0;
    let formulas = 0;
    let pivots = 0;
    const names: string[] = [];
    for (const tab of tabs) {
      if (typeof tab?.name === "string" && tab.name.trim() && names.length < 4) {
        names.push(tab.name.trim().slice(0, 24));
      }
      if (Array.isArray(tab?.pivotTables)) pivots += tab.pivotTables.length;
      const cellMap = tab?.cells;
      if (cellMap && typeof cellMap === "object") {
        for (const cell of Object.values(cellMap)) {
          if (!cell || typeof cell !== "object") continue;
          const hasFormula = typeof cell.f === "string" && cell.f.trim() !== "";
          const hasValue = cell.v !== undefined && cell.v !== null && String(cell.v) !== "";
          if (hasFormula || hasValue) cells += 1;
          if (hasFormula) formulas += 1;
        }
      }
    }
    const charts = Array.isArray(parsed?.charts) ? parsed.charts.length : 0;
    const extras: string[] = [];
    if (formulas > 0) extras.push(`公式 ${formulas} 个`);
    if (charts > 0) extras.push(`图表 ${charts} 张`);
    if (pivots > 0) extras.push(`透视表 ${pivots} 张`);
    return {
      cellCount: cells,
      sheetCount: tabs.length || 1,
      sheetNames: names,
      extraSummary: extras.length ? extras.join("、") : undefined,
    };
  } catch {
    return { cellCount: 0, sheetCount: 1, sheetNames: [] };
  }
}

function summarizeSlidesJson(raw: string): {
  slideCount: number;
  elementCount: number;
  headings: string[];
  themeName?: string;
} {
  if (!raw || raw.length > MAX_FAST_PARSE_BYTES) {
    return { slideCount: 0, elementCount: 0, headings: [] };
  }
  try {
    const parsed = JSON.parse(raw) as {
      theme?: { name?: string };
      slides?: Array<{ elements?: Array<Record<string, unknown>> }>;
    };
    const slides = Array.isArray(parsed?.slides) ? parsed.slides : [];
    let elements = 0;
    const headings: string[] = [];
    for (const slide of slides) {
      const list = Array.isArray(slide?.elements) ? slide.elements : [];
      elements += list.length;
      if (headings.length < 4) {
        for (const el of list) {
          if (el?.type === "text" && Array.isArray(el.paragraphs)) {
            const firstPara = el.paragraphs[0] as { runs?: Array<{ text?: string }> } | undefined;
            const text = (firstPara?.runs ?? [])
              .map((r) => (typeof r?.text === "string" ? r.text : ""))
              .join("")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 24);
            if (text) {
              headings.push(text);
              break;
            }
          }
        }
      }
    }
    return {
      slideCount: slides.length,
      elementCount: elements,
      headings,
      themeName: typeof parsed?.theme?.name === "string" ? parsed.theme.name : undefined,
    };
  } catch {
    return { slideCount: 0, elementCount: 0, headings: [] };
  }
}

function readItemSnapshot(db: OfficeDb, app: OfficeAppId, id: string): ItemSnapshot | undefined {
  if (!id) return undefined;
  try {
    const table = TABLE_BY_APP[app];
    const extraCols = app === "docs" ? ", word_count" : "";
    const row = db.get<Record<string, unknown>>(
      `SELECT id, title, starred, trashed, revision, content_json${extraCols} FROM ${table} WHERE id = ?`,
      id,
    );
    if (!row) return undefined;
    const title = String(row.title || "未命名").trim() || "未命名";
    const starred = Number(row.starred ?? 0) === 1;
    const trashed = Number(row.trashed ?? 0) === 1;
    const revision = Number(row.revision ?? 1) || 1;
    const contentJson = typeof row.content_json === "string" ? row.content_json : "";

    if (app === "docs") {
      const words = Number(row.word_count ?? 0) || 0;
      const docMeta = summarizeDocJson(contentJson);
      return {
        id,
        app,
        title,
        starred,
        trashed,
        revision,
        metric: words,
        secondaryMetric: docMeta.blockCount,
        labels: docMeta.headings,
      };
    }
    if (app === "sheets") {
      const sheetMeta = summarizeSheetJson(contentJson);
      return {
        id,
        app,
        title,
        starred,
        trashed,
        revision,
        metric: sheetMeta.cellCount,
        secondaryMetric: sheetMeta.sheetCount,
        labels: sheetMeta.sheetNames,
        extraSummary: sheetMeta.extraSummary,
      };
    }
    const slideMeta = summarizeSlidesJson(contentJson);
    return {
      id,
      app,
      title,
      starred,
      trashed,
      revision,
      metric: slideMeta.slideCount,
      secondaryMetric: slideMeta.elementCount,
      labels: slideMeta.headings,
      extraSummary: slideMeta.themeName ? `主题：${slideMeta.themeName}` : undefined,
    };
  } catch {
    return undefined;
  }
}

function formatSignedDelta(delta: number, unit: string): string {
  if (!Number.isFinite(delta) || delta === 0) return "";
  return delta > 0 ? `，净增 +${delta} ${unit}` : `，调整 ${delta} ${unit}`;
}

function buildEditSummary(snap: ItemSnapshot, initialMetric: number, actionHint?: string): string {
  const delta = snap.metric - initialMetric;
  if (snap.app === "docs") {
    const parts: string[] = [`当前 ${snap.metric} 字${formatSignedDelta(delta, "字")}`];
    if (snap.secondaryMetric > 0) parts.push(`${snap.secondaryMetric} 个内容块`);
    if (snap.labels.length > 0) parts.push(`涉及章节：${snap.labels.join("、")}`);
    if (actionHint) parts.push(actionHint);
    return parts.join(" · ");
  }
  if (snap.app === "sheets") {
    const parts: string[] = [
      `${snap.secondaryMetric} 个工作表`,
      `${snap.metric} 个非空单元格${formatSignedDelta(delta, "格")}`,
    ];
    if (snap.labels.length > 0) parts.push(`工作表：${snap.labels.join("、")}`);
    if (snap.extraSummary) parts.push(snap.extraSummary);
    if (actionHint) parts.push(actionHint);
    return parts.join(" · ");
  }
  const parts: string[] = [`共 ${snap.metric} 页${formatSignedDelta(delta, "页")}`];
  if (snap.secondaryMetric > 0) parts.push(`${snap.secondaryMetric} 个页面元素`);
  if (snap.extraSummary) parts.push(snap.extraSummary);
  if (snap.labels.length > 0) parts.push(`页面：${snap.labels.join("、")}`);
  if (actionHint) parts.push(actionHint);
  return parts.join(" · ");
}

function maybeReinforceOfficeMemory(
  store: Store,
  snap: ItemSnapshot,
  reason: "starred" | "authored",
): void {
  try {
    const noun = NOUN_BY_APP[snap.app];
    const entityKey = `office:${snap.app}:${snap.id}`;
    if (reason === "starred") {
      recordMemoryItem(store, {
        content: `用户在 Heron 办公套件中星标收藏了${noun}《${snap.title}》`,
        dimension: "interests",
        layer: "episodic",
        sourceKind: "bookmark",
        entityKeys: [entityKey],
        tags: ["office", snap.app, "starred"],
        provenanceTags: ["office", `office:${snap.app}`, snap.id],
        salience: 0.78,
        confidence: 0.8,
      });
      return;
    }
    const isSubstantive =
      (snap.app === "docs" && snap.metric >= 80) ||
      (snap.app === "sheets" && snap.metric >= 12) ||
      (snap.app === "slides" && snap.metric >= 2 && snap.secondaryMetric >= 4);
    if (!isSubstantive) return;
    const detail = snap.labels.length ? `（涵盖：${snap.labels.slice(0, 3).join("、")}）` : "";
    recordMemoryItem(store, {
      content: `用户在 Heron 中编写并持续维护${noun}《${snap.title}》${detail}`,
      dimension: "goals",
      layer: "episodic",
      sourceKind: "artifact_saved",
      entityKeys: [entityKey],
      tags: ["office", snap.app],
      provenanceTags: ["office", `office:${snap.app}`, snap.id],
      salience: 0.72,
      confidence: 0.78,
    });
  } catch {
    // non-fatal memory hook
  }
}

interface ParsedOfficeRoute {
  app?: OfficeAppId;
  itemId?: string;
  subPath: string;
}

function parseOfficePath(pathname: string): ParsedOfficeRoute | null {
  const clean = pathname.split("?")[0] || "";
  if (!clean.startsWith("/api/office")) return null;
  const rest = clean.slice("/api/office".length).replace(/^\/+/, "");
  if (!rest) return null;
  const parts = rest.split("/").filter(Boolean);
  const head = parts[0];
  if (head === "docs" || head === "sheets" || head === "slides") {
    const second = parts[1] ? decodeURIComponent(parts[1]) : undefined;
    const reserved = new Set(["tree", "templates", "themes", "import", "import-docx"]);
    const itemId = second && !reserved.has(second) ? second : undefined;
    const subPath = itemId ? parts.slice(2).join("/") : parts.slice(1).join("/");
    return { app: head, itemId, subPath };
  }
  return { subPath: parts.join("/") };
}

function shouldSkipOfficeActivity(method: string, parsed: ParsedOfficeRoute): boolean {
  const upper = method.toUpperCase();
  if (upper === "HEAD" || upper === "OPTIONS") return true;
  // Binary asset uploads are immediately followed by doc/sheet/slide mutations.
  if (parsed.subPath.startsWith("uploads") || parsed.subPath.startsWith("files")) return true;
  if (upper === "GET") {
    // Only file downloads/exports on GET represent an intentional user action.
    return !(parsed.app && parsed.itemId && (parsed.subPath === "export" || parsed.subPath.endsWith("/export")));
  }
  // Read-only AI queries, password unlock tokens, and read-only pivot refresh do not mutate items.
  if (
    parsed.subPath === "ai" ||
    parsed.subPath === "ask" ||
    parsed.subPath.endsWith("/unlock") ||
    (parsed.subPath.includes("pivot-tables/") && parsed.subPath.endsWith("/refresh"))
  ) {
    return true;
  }
  return false;
}

function extractCreatedId(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const obj = payload as Record<string, unknown>;
  if (typeof obj.id === "string" && obj.id) return obj.id;
  if (obj.item && typeof obj.item === "object") {
    const itemId = (obj.item as Record<string, unknown>).id;
    if (typeof itemId === "string" && itemId) return itemId;
  }
  return undefined;
}

function actionHintForSubPath(app: OfficeAppId, method: string, subPath: string): string | undefined {
  if (!subPath) return undefined;
  if (subPath === "tree") return "调整页面层级结构";
  if (subPath === "replace-text" || subPath === "replace") return "执行查找替换";
  if (subPath.startsWith("blocks")) return "更新内容块";
  if (subPath.startsWith("versions") && subPath.endsWith("restore")) return "回滚至历史版本";
  if (subPath.startsWith("versions") && method === "POST") return "保存手动历史版本";
  if (app === "sheets") {
    if (subPath.endsWith("/values")) return "编辑单元格数据";
    if (subPath.endsWith("/formulas")) return "编辑公式";
    if (subPath.endsWith("/format")) return "调整单元格样式";
    if (subPath.endsWith("/rows") || subPath.endsWith("/cols")) return "调整行列结构";
    if (subPath.endsWith("/merge")) return "合并/拆分单元格";
    if (subPath.endsWith("/sort")) return "执行区域排序";
    if (subPath.includes("conditional-formats")) return "配置条件格式";
    if (subPath.includes("sparklines")) return "配置迷你图";
    if (subPath.includes("filter-views")) return "更新筛选视图";
    if (subPath.includes("validations")) return "配置数据验证";
    if (subPath.includes("notes")) return "编辑单元格批注";
    if (subPath.startsWith("tabs")) return "管理工作表标签";
    if (subPath.includes("images")) return "编辑表格图片";
    if (subPath.endsWith("/transform") || subPath === "clean") return "执行数据清洗/转换";
    if (subPath.startsWith("charts")) return "编辑数据图表";
    if (subPath.startsWith("pivot-tables")) return "配置数据透视表";
  }
  if (app === "slides") {
    if (subPath === "slides/reorder") return "调整幻灯片顺序";
    if (subPath.startsWith("slides") && subPath.includes("elements/group")) return "组合幻灯片元素";
    if (subPath.startsWith("slides") && subPath.includes("elements/ungroup")) return "取消组合元素";
    if (subPath.startsWith("slides") && subPath.includes("animation")) return "配置元素动画";
    if (subPath.startsWith("slides") && subPath.includes("elements")) return "编辑幻灯片元素";
    if (subPath.startsWith("slides")) return "编辑幻灯片页面";
    if (subPath.startsWith("layouts")) return "定制幻灯片母版/版式";
  }
  return undefined;
}

export function attachOfficeActivityMiddleware(
  router: express.Router,
  options: {
    store: Store;
    db: OfficeDb;
    onActivity?: (entry: ActivityEntry, meta: { created: boolean; updated?: boolean }) => void;
  },
): void {
  const { store, db, onActivity } = options;

  const notify = (result: RecordActivityResult) => {
    if ((result.created || result.updated) && result.entry) {
      onActivity?.(result.entry, { created: result.created, updated: result.updated });
    }
  };

  router.use("/api/office", (req, res, next) => {
    const fullPath = `/api/office${req.path}`;
    const parsed = parseOfficePath(fullPath);
    if (!parsed || shouldSkipOfficeActivity(req.method, parsed)) {
      next();
      return;
    }

    const beforeSnap =
      parsed.app && parsed.itemId ? readItemSnapshot(db, parsed.app, parsed.itemId) : undefined;

    let responsePayload: unknown;
    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      responsePayload = body;
      return origJson(body);
    }) as typeof res.json;

    res.on("finish", () => {
      if (res.statusCode < 200 || res.statusCode >= 300) return;
      try {
        const method = req.method.toUpperCase();

        // 1. Shared routes: workbench -> office import, folders, cross-app trash
        if (!parsed.app) {
          if (parsed.subPath === "workbench-import" && method === "POST" && responsePayload && typeof responsePayload === "object") {
            const payload = responsePayload as Record<string, unknown>;
            const targetApp = payload.app === "sheets" ? "sheets" : "docs";
            const targetId = typeof payload.id === "string" ? payload.id : "";
            const title = typeof payload.title === "string" && payload.title ? payload.title : "工作台产物";
            const rec = recordActivity(store, {
              kind: KIND_BY_APP[targetApp],
              source: SOURCE_BY_APP[targetApp],
              title: `从工作台导入${NOUN_BY_APP[targetApp]}《${title}》`,
              summary: `将工作台交付产物导入为可编辑${NOUN_BY_APP[targetApp]}《${title}》。`,
              targetRef: `${targetApp}:${targetId}`,
              url: targetId ? `#/office/${targetApp}/${encodeURIComponent(targetId)}` : `#/office/${targetApp}`,
              dedupeKey: `office_wb_import:${targetApp}:${targetId || Date.now()}`,
              metadata: { actor: "user", app: targetApp, action: "workbench_import", itemId: targetId },
            });
            notify(rec);
            return;
          }
          if (parsed.subPath === "folders" && method === "POST" && responsePayload && typeof responsePayload === "object") {
            const folder = (responsePayload as Record<string, unknown>).folder as Record<string, unknown> | undefined;
            const folderName = typeof folder?.name === "string" ? folder.name : "";
            const folderId = typeof folder?.id === "string" ? folder.id : "";
            if (folderName) {
              const rec = recordActivity(store, {
                kind: "office_doc",
                source: "云空间",
                title: `新建云空间文件夹「${folderName}」`,
                summary: `在办公套件云空间中创建了目录「${folderName}」。`,
                targetRef: `folder:${folderId}`,
                url: "#/office/docs",
                dedupeKey: `office_folder:create:${folderId || folderName}`,
                metadata: { actor: "user", action: "folder_create", folderId },
              });
              notify(rec);
            }
            return;
          }
          if (parsed.subPath.startsWith("folders/") && (method === "PATCH" || method === "DELETE")) {
            const folderId = parsed.subPath.slice("folders/".length);
            const folder = responsePayload && typeof responsePayload === "object"
              ? ((responsePayload as Record<string, unknown>).folder as Record<string, unknown> | undefined)
              : undefined;
            const folderName =
              (typeof folder?.name === "string" && folder.name) ||
              (typeof (req.body as Record<string, unknown> | undefined)?.name === "string"
                ? String((req.body as Record<string, unknown>).name)
                : folderId);
            const rec = recordActivity(store, {
              kind: "office_doc",
              source: "云空间",
              title: method === "DELETE" ? `删除云空间文件夹「${folderName}」` : `重命名云空间文件夹「${folderName}」`,
              summary:
                method === "DELETE"
                  ? `移除了办公套件云空间目录「${folderName}」。`
                  : `更新了云空间目录「${folderName}」的名称或层级。`,
              targetRef: `folder:${folderId}`,
              url: "#/office/docs",
              dedupeKey: `office_folder:${method}:${folderId}:${Math.floor(Date.now() / 5_000)}`,
              metadata: { actor: "user", action: method === "DELETE" ? "folder_delete" : "folder_rename", folderId },
            });
            notify(rec);
            return;
          }
          if (parsed.subPath === "trash/restore" && method === "POST" && responsePayload && typeof responsePayload === "object") {
            const payload = responsePayload as Record<string, unknown>;
            const restored = Number(payload.restored ?? payload.restoredCount ?? 0);
            if (restored > 0) {
              const rec = recordActivity(store, {
                kind: "office_doc",
                source: "办公回收站",
                title: `从回收站恢复 ${restored} 项办公文件`,
                summary: `在办公套件跨应用回收站中批量恢复了 ${restored} 项内容。`,
                url: "#/office/docs",
                dedupeKey: `office_trash_restore:${Math.floor(Date.now() / 10_000)}`,
                metadata: { actor: "user", action: "trash_restore", restoredCount: restored },
              });
              notify(rec);
            }
            return;
          }
          if (parsed.subPath.startsWith("trash") && method === "DELETE" && responsePayload && typeof responsePayload === "object") {
            const payload = responsePayload as Record<string, unknown>;
            const purged = Number(payload.purged ?? payload.deleted ?? 1);
            const rec = recordActivity(store, {
              kind: "office_doc",
              source: "办公回收站",
              title: parsed.subPath === "trash" ? `清空办公回收站（${purged} 项）` : "从回收站彻底删除办公文件",
              summary: `在办公套件回收站中永久清理了 ${purged} 项办公文件。`,
              url: "#/office/docs",
              dedupeKey: `office_trash_purge:${parsed.subPath}:${Math.floor(Date.now() / 10_000)}`,
              metadata: { actor: "user", action: "trash_purge", purgedCount: purged },
            });
            notify(rec);
          }
          return;
        }

        // 2. App-specific routes: docs / sheets / slides
        const app = parsed.app;
        const kind = KIND_BY_APP[app];
        const source = SOURCE_BY_APP[app];
        const noun = NOUN_BY_APP[app];
        const resolvedId = parsed.itemId ?? extractCreatedId(responsePayload);
        const deepUrl = resolvedId ? `#/office/${app}/${encodeURIComponent(resolvedId)}` : `#/office/${app}`;
        const targetRef = resolvedId ? `${app}:${resolvedId}` : undefined;

        // 2a. Export (GET /:id/export)
        if (method === "GET" && (parsed.subPath === "export" || parsed.subPath.endsWith("/export"))) {
          const snap = beforeSnap ?? (resolvedId ? readItemSnapshot(db, app, resolvedId) : undefined);
          if (!snap) return;
          const format = String(req.query.format || (app === "docs" ? "md" : app === "sheets" ? "xlsx" : "pptx")).toUpperCase();
          const quarterBucket = Math.floor(Date.now() / (15 * 60_000));
          const rec = recordActivity(store, {
            kind,
            source,
            title: `导出${noun}《${snap.title}》（${format}）`,
            summary: `将${noun}《${snap.title}》导出为 ${format} 文件。`,
            targetRef,
            url: deepUrl,
            dedupeKey: `office_export:${app}:${snap.id}:${format}:${quarterBucket}`,
            metadata: { actor: "user", app, itemId: snap.id, action: "export", format },
          });
          notify(rec);
          return;
        }

        // 2b. Trash & Delete
        const isForceDelete =
          method === "DELETE" &&
          !parsed.subPath &&
          (req.query.force === "1" || req.query.force === "true");
        const isSoftTrash =
          (method === "DELETE" && !parsed.subPath && !isForceDelete) ||
          (method === "POST" && parsed.subPath === "trash");
        if (isForceDelete || isSoftTrash) {
          const title = beforeSnap?.title || "办公文件";
          const idKey = resolvedId || title;
          const rec = recordActivity(store, {
            kind,
            source,
            title: isForceDelete ? `彻底删除${noun}《${title}》` : `将${noun}《${title}》移入回收站`,
            summary: isForceDelete
              ? `从本地办公数据库中永久移除了${noun}《${title}》。`
              : `将${noun}《${title}》移入回收站，可随时恢复。`,
            targetRef,
            url: `#/office/${app}`,
            dedupeKey: `office_${isForceDelete ? "delete" : "trash"}:${app}:${idKey}:${Math.floor(Date.now() / 5_000)}`,
            metadata: { actor: "user", app, itemId: resolvedId, action: isForceDelete ? "delete" : "trash" },
          });
          notify(rec);
          return;
        }

        // 2c. Restore from trash
        if (method === "POST" && parsed.subPath === "restore" && resolvedId) {
          const afterSnap = readItemSnapshot(db, app, resolvedId) ?? beforeSnap;
          const title = afterSnap?.title || "办公文件";
          const rec = recordActivity(store, {
            kind,
            source,
            title: `恢复${noun}《${title}》`,
            summary: `从回收站恢复了${noun}《${title}》。`,
            targetRef,
            url: deepUrl,
            dedupeKey: `office_restore:${app}:${resolvedId}:${Math.floor(Date.now() / 5_000)}`,
            metadata: { actor: "user", app, itemId: resolvedId, action: "restore" },
          });
          notify(rec);
          return;
        }

        // 2d. Comments (coalesce per 15-min comment group)
        if (parsed.subPath.startsWith("comments") && method === "POST" && resolvedId) {
          const afterSnap = readItemSnapshot(db, app, resolvedId) ?? beforeSnap;
          if (!afterSnap) return;
          const commentText =
            typeof (req.body as Record<string, unknown> | undefined)?.body === "string"
              ? String((req.body as Record<string, unknown>).body).replace(/\s+/g, " ").trim().slice(0, 80)
              : "";
          const rec = recordActivity(store, {
            kind,
            source,
            title: `评论${noun}《${afterSnap.title}》`,
            summary: commentText ? `发表评论：「${commentText}」` : `在${noun}《${afterSnap.title}》中添加了批注评论。`,
            targetRef,
            url: deepUrl,
            dedupeKey: `office_comment:${app}:${resolvedId}`,
            coalesceWindowMs: COMMENT_SESSION_WINDOW_MS,
            coalesceGroup: "comment",
            mergeSession: (prev) => {
              const count = (typeof prev.metadata?.editCount === "number" ? prev.metadata.editCount : 1) + 1;
              return {
                title: `评论${noun}《${afterSnap.title}》`,
                summary: `累计发表 ${count} 条评论${commentText ? `，最新：「${commentText}」` : ""}`,
              };
            },
            metadata: { actor: "user", app, itemId: resolvedId, action: "comment" },
          });
          notify(rec);
          return;
        }
        if (parsed.subPath.startsWith("comments")) {
          // Resolving/deleting comments doesn't need noisy separate entries.
          return;
        }

        // 2e. Create / Import / Duplicate / AI Translate Copy
        const isCreate = method === "POST" && !parsed.itemId && parsed.subPath === "";
        const isImport = method === "POST" && (parsed.subPath === "import" || parsed.subPath === "import-docx");
        const isDuplicate = method === "POST" && parsed.subPath === "duplicate";
        const isTranslate = method === "POST" && parsed.subPath === "translate";

        if (isCreate || isImport || isDuplicate || isTranslate) {
          const newId = extractCreatedId(responsePayload) ?? resolvedId;
          if (!newId) return;
          const snap = readItemSnapshot(db, app, newId);
          if (!snap) return;
          const newUrl = `#/office/${app}/${encodeURIComponent(newId)}`;
          const newRef = `${app}:${newId}`;
          const verb = isImport
            ? "导入"
            : isDuplicate
              ? "复制生成"
              : isTranslate
                ? "AI 翻译生成"
                : "新建";
          const summary = buildEditSummary(snap, snap.metric, isImport ? "外部文件导入" : undefined);
          const rec = recordActivity(store, {
            kind,
            source,
            title: `${verb}${noun}《${snap.title}》`,
            summary,
            targetRef: newRef,
            url: newUrl,
            dedupeKey: `office_create:${app}:${newId}`,
            coalesceWindowMs: EDIT_SESSION_WINDOW_MS,
            coalesceGroup: "edit",
            metadata: {
              actor: "user",
              app,
              itemId: newId,
              action: isImport ? "import" : isTranslate ? "translate" : isDuplicate ? "duplicate" : "create",
              createdInSession: true,
              initialMetric: snap.metric,
              currentMetric: snap.metric,
              revision: snap.revision,
            },
          });
          if (isImport || isTranslate) {
            maybeReinforceOfficeMemory(store, snap, "authored");
          }
          notify(rec);
          return;
        }

        // 2f. Content / Metadata Edits (autosave PATCH + granular block/sheet/slide mutations)
        if (!resolvedId) return;
        const afterSnap = readItemSnapshot(db, app, resolvedId);
        if (!afterSnap || afterSnap.trashed) return;

        // Detect explicit star toggle
        if (!beforeSnap?.starred && afterSnap.starred) {
          maybeReinforceOfficeMemory(store, afterSnap, "starred");
        }

        const baselineMetric = beforeSnap ? beforeSnap.metric : afterSnap.metric;
        const actionHint = actionHintForSubPath(app, method, parsed.subPath);
        const initialSummary = buildEditSummary(afterSnap, baselineMetric, actionHint);

        const rec = recordActivity(store, {
          kind,
          source,
          title: `编辑${noun}《${afterSnap.title}》`,
          summary: initialSummary,
          targetRef,
          url: deepUrl,
          dedupeKey: `office_edit:${app}:${resolvedId}`,
          coalesceWindowMs: EDIT_SESSION_WINDOW_MS,
          coalesceGroup: "edit",
          mergeSession: (prev) => {
            const createdInSession = Boolean(prev.metadata?.createdInSession);
            const sessionBaseline =
              typeof prev.metadata?.initialMetric === "number" ? prev.metadata.initialMetric : baselineMetric;
            const prevMemSynced = Boolean(prev.metadata?.memorySynced);
            if (!prevMemSynced) {
              maybeReinforceOfficeMemory(store, afterSnap, "authored");
            }
            const prefix = createdInSession ? `新建并编辑${noun}` : `编辑${noun}`;
            return {
              title: `${prefix}《${afterSnap.title}》`,
              summary: buildEditSummary(afterSnap, sessionBaseline, actionHint),
              url: deepUrl,
              metadata: {
                initialMetric: sessionBaseline,
                currentMetric: afterSnap.metric,
                revision: afterSnap.revision,
                memorySynced: true,
              },
            };
          },
          metadata: {
            actor: "user",
            app,
            itemId: resolvedId,
            action: "edit",
            initialMetric: baselineMetric,
            currentMetric: afterSnap.metric,
            revision: afterSnap.revision,
            memorySynced: false,
          },
        });
        if (rec.created) {
          maybeReinforceOfficeMemory(store, afterSnap, "authored");
        }
        notify(rec);
      } catch {
        // Activity logging is strictly non-blocking and must never impact user responses.
      }
    });

    next();
  });
}
