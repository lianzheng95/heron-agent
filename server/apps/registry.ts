/**
 * Heron Office Suite registry.
 *
 * This is the single place that knows which first-party productivity apps
 * exist. Adding an app is one import + one line in `OFFICE_APPS`; everything
 * derived from it stays automatic:
 *
 *   - `/api/office/*` shared routes (drive folders, cross-app search,
 *     capabilities catalog, suite overview);
 *   - the `office_*` plugin manifests, and therefore the Agent's tool list;
 *   - the frontend suite shell (which reads `/api/office/capabilities`).
 */
import type express from "express";
import fs from "node:fs";
import { closeOfficeDb, lazyOfficeDb, officeDbPath } from "./db.js";
import { createFolder, deleteFolder, listFolders, updateFolder } from "./folders.js";
import { listArchives, readArchive } from "./archives.js";
import { buildOfficeCorePlugin } from "./core-plugin.js";
import { importArtifact, listImportableArtifacts } from "./bridge.js";
import {
  deleteTrash,
  listTrash,
  normalizeTrashApp,
  normalizeTrashLimit,
  normalizeTrashOffset,
  parseTrashEntries,
  restoreTrash,
} from "./trash.js";
import { docsApp } from "./docs/manifest.js";
import { sheetsApp } from "./sheets/manifest.js";
import { slidesApp } from "./slides/manifest.js";
import type {
  OfficeApp,
  OfficeAppId,
  OfficeAppStats,
  OfficeItemSummary,
  OfficeRouteContext,
  OfficeSearchHit,
} from "./types.js";
import type { PluginManifest } from "../plugins/types.js";
import type { ActivityEntry } from "../activity-journal.js";
import type { Store } from "../store.js";
import { attachOfficeActivityMiddleware } from "./activity.js";
import type { SearchOfficeHit } from "../search.js";
import { intValue, cleanText, objectBody } from "./util.js";

/** All registered apps. Order drives the suite shell tab order. */
export const OFFICE_APPS: OfficeApp[] = [docsApp, sheetsApp, slidesApp];

/**
 * Plugin manifests registered into the built-in catalog
 * (`server/plugins/registry.ts`). The suite-core plugin is shared; each app
 * contributes its own plugin with its own tools and permission switches.
 */
export const OFFICE_APP_PLUGINS: PluginManifest[] = [
  ...OFFICE_APPS.map((app) => app.plugin),
  buildOfficeCorePlugin(OFFICE_APPS),
];

export function officeApp(id: string): OfficeApp | undefined {
  return OFFICE_APPS.find((app) => app.id === id);
}

export function officeAppIds(): OfficeAppId[] {
  return OFFICE_APPS.map((app) => app.id);
}

/** Bound on the cross-app block contributed to the global top-bar search. */
export const OFFICE_GLOBAL_SEARCH_LIMIT = 8;

/**
 * Cross-app office search for Heron's global search box (`GET /api/search`).
 *
 * Contract (v0.27.0):
 *   - blank query → `[]`;
 *   - result rows are lean `SearchOfficeHit`s (`app/id/title/icon/preview/
 *     updatedAt/starred/trashed:false`), newest-updated first, at most `limit`;
 *   - the suite's `office.db` is NOT created just because the user searched:
 *     if the file does not exist there are no office documents to find;
 *   - a corrupt database or a single broken app is isolated — global search
 *     degrades to fewer (or zero) office hits and never throws.
 */
export function searchOffice(store: Store, rawQuery: string, limit = OFFICE_GLOBAL_SEARCH_LIMIT): SearchOfficeHit[] {
  const query = cleanText(rawQuery, 200);
  if (!query) return [];
  const max = intValue(limit, OFFICE_GLOBAL_SEARCH_LIMIT, 1, 20);
  // Avoid the side effect of lazily creating <user>/.heron/office.db on every
  // global search for users who never opened an office app.
  try {
    if (!fs.existsSync(officeDbPath(store))) return [];
  } catch {
    return [];
  }
  const db = lazyOfficeDb(store);
  const hits: SearchOfficeHit[] = [];
  for (const app of OFFICE_APPS) {
    try {
      for (const item of app.search(db, query, max)) {
        if (!item || typeof item.id !== "string" || !item.id || typeof item.title !== "string") continue;
        hits.push({
          app: app.id,
          id: item.id,
          title: item.title,
          icon: item.icon || app.icon,
          ...(item.preview ? { preview: item.preview } : item.snippet ? { preview: item.snippet } : {}),
          ...(item.snippet ? { snippet: item.snippet } : {}),
          updatedAt: item.updatedAt,
          starred: Boolean(item.starred),
          trashed: false,
        });
      }
    } catch {
      // One broken app (or a corrupt DB) must never break global search.
    }
  }
  hits.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return hits.slice(0, max);
}

/**
 * Cross-app "recently opened / starred" digest for the suite home (v0.27.0).
 *
 * Reuses only the generic `stats()` hook each app already exposes, so adding an
 * app keeps requiring zero changes here. Each app's full recent list remains in
 * `apps[].stats.recent`; the digest is a merged, bounded (5) convenience view.
 */
function digestItems(
  apps: ReadonlyArray<{ stats: OfficeAppStats }>,
  predicate?: (item: OfficeItemSummary) => boolean,
): OfficeItemSummary[] {
  const items: OfficeItemSummary[] = [];
  for (const app of apps) {
    try {
      items.push(...app.stats.recent.filter((item) => !predicate || predicate(item)));
    } catch {
      // stats() is already guarded; keep the digest best-effort anyway.
    }
  }
  return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5);
}

export interface OfficeRoutesOptions {
  store: Store;
  fail: (res: express.Response, status: number, code: string, error: string) => void;
  onActivity?: (entry: ActivityEntry, meta: { created: boolean; updated?: boolean }) => void;
}

/**
 * Mount the whole suite on a per-user router. Called once from `buildUserApp`,
 * so every route inherits the existing identity resolution (`x-user`) and error
 * shape (`{ ok:false, code, error }`).
 */
export function registerOfficeRoutes(router: express.Router, { store, fail, onActivity }: OfficeRoutesOptions): void {
  // Lazy: mounting the routes must not open <user>/.heron/office.db until the
  // first office request (see lazyOfficeDb for the Windows file-handle reason).
  const db = lazyOfficeDb(store);
  const context: OfficeRouteContext = { store, db, fail, onActivity };

  // User UI activity perception across Docs, Sheets, Slides, Drive Folders & Trash.
  attachOfficeActivityMiddleware(router, { store, db, onActivity });

  // ------------------------------------------------------------- shared: drive
  router.get("/api/office/archives", (req, res) => {
    const folder = req.query.folderId;
    if (folder !== undefined && (typeof folder !== "string" || !folder)) {
      return fail(res, 400, "bad_folder", "请指定一个文件夹");
    }
    res.set("Cache-Control", "private, no-store").json({ ok: true, files: listArchives(db, folder) });
  });

  router.get("/api/office/archives/:id", (req, res) => {
    const file = readArchive(db, req.params.id);
    if (!file) return fail(res, 404, "archive_unavailable", "副本不存在或内容校验失败");
    res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
    res.attachment(file.row.filename).send(file.buffer);
  });

  router.get("/api/office/folders", (_req, res) => {
    res.json({ ok: true, folders: listFolders(db) });
  });

  router.post("/api/office/folders", (req, res) => {
    const result = createFolder(db, objectBody(req.body));
    if (!result.ok) return fail(res, 400, "bad_folder", result.error);
    res.status(201).json({ ok: true, folder: result.folder });
  });

  router.patch("/api/office/folders/:id", (req, res) => {
    const result = updateFolder(db, req.params.id, objectBody(req.body));
    if (!result.ok) return fail(res, result.error === "文件夹不存在" ? 404 : 400, "bad_folder", result.error);
    res.json({ ok: true, folder: result.folder });
  });

  router.delete("/api/office/folders/:id", (req, res) => {
    const result = deleteFolder(db, req.params.id);
    if (!result.ok) return fail(res, 404, "bad_folder", result.error);
    res.json({ ok: true, removed: result.removed, movedItems: result.movedItems });
  });

  // ------------------------------------------- shared: workbench → office bridge
  // Workbench deliverables (Markdown / CSV / XLSX) become editable online docs or
  // sheets. The bridge only reads the existing workbench artifacts table.
  router.get("/api/office/workbench-artifacts", (_req, res) => {
    res.json({ ok: true, artifacts: listImportableArtifacts(store) });
  });

  router.post("/api/office/workbench-import", async (req, res) => {
    const body = objectBody(req.body);
    try {
      const result = await importArtifact(store, db, String(body.artifactId ?? ""), {
        title: cleanText(body.title, 200) || undefined,
        folderId: cleanText(body.folderId, 80) || undefined,
      });
      res.status(201).json({ ok: true, ...result });
    } catch (error) {
      fail(res, 400, "workbench_import_failed", error instanceof Error ? error.message : String(error));
    }
  });

  // ------------------------------------------------------ shared: search & home
  router.get("/api/office/search", (req, res) => {
    const query = cleanText(req.query.q, 200);
    const limit = intValue(req.query.limit, 20, 1, 50);
    if (!query) {
      res.json({ ok: true, query, hits: [] satisfies OfficeSearchHit[] });
      return;
    }
    const hits: OfficeSearchHit[] = [];
    for (const app of OFFICE_APPS) {
      try {
        hits.push(...app.search(db, query, limit));
      } catch {
        // one broken app must not break the whole suite search
      }
    }
    hits.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    res.json({ ok: true, query, hits: hits.slice(0, limit) });
  });

  router.get("/api/office/overview", (_req, res) => {
    const apps = OFFICE_APPS.map((app) => {
      let stats;
      try {
        stats = app.stats(db);
      } catch {
        stats = { total: 0, starred: 0, trashed: 0, recent: [] };
      }
      return {
        id: app.id,
        label: app.label,
        shortLabel: app.shortLabel,
        icon: app.icon,
        description: app.description,
        accent: app.accent,
        stats,
      };
    });
    // v0.27.0：办公首页聚合「最近打开 / 收藏」——跨三个应用合并、按更新时间倒序各取 5 条。
    // 兼容旧客户端：apps/folders/suite 结构不变，只是新增两个数组字段。
    res.json({
      ok: true,
      suite: { id: "heron-office", name: "Heron 办公套件", version: 1 },
      apps,
      folders: listFolders(db),
      recent: digestItems(apps),
      starred: digestItems(apps, (item) => item.starred),
    });
  });

  /**
   * Machine-readable API catalog. This is the contract the Agent documentation
   * and the suite shell are built from: tools come straight from the plugin
   * manifests, HTTP endpoints from each app's `api` list.
   */
  router.get("/api/office/capabilities", (_req, res) => {
    res.json({
      ok: true,
      suite: { id: "heron-office", name: "Heron 办公套件", version: 1 },
      apps: OFFICE_APPS.map((app) => ({
        id: app.id,
        label: app.label,
        shortLabel: app.shortLabel,
        icon: app.icon,
        description: app.description,
        accent: app.accent,
        pluginId: app.plugin.id,
        api: app.api,
        tools: app.plugin.tools.map((tool) => ({
          name: tool.name,
          label: tool.label,
          description: tool.description,
          risk: tool.risk,
          parameters: tool.parameters,
        })),
      })),
      sharedApi: [
        "GET /api/office/overview",
        "GET /api/office/search?q=",
        "GET /api/office/trash?app=&limit=&offset=",
        "POST /api/office/trash/restore",
        "DELETE /api/office/trash?app=&id=",
        "DELETE /api/office/trash/:app/:id",
        "DELETE /api/office/trash",
        "GET /api/office/folders",
        "POST /api/office/folders",
        "PATCH /api/office/folders/:id",
        "DELETE /api/office/folders/:id",
        "GET /api/office/workbench-artifacts",
        "POST /api/office/workbench-import",
        "GET /api/office/capabilities",
      ],
      sharedTools: OFFICE_APP_PLUGINS.find((plugin) => plugin.id === "office_core")?.tools.map((tool) => tool.name) ?? [],
      totalTools: OFFICE_APP_PLUGINS.reduce((sum, plugin) => sum + plugin.tools.length, 0),
    });
  });

  // ------------------------------------- shared: cross-app recycle bin (trash)
  // 三个应用各自的回收站行合并成一份视图：最近删除的在前，可按应用筛选分页；
  // 批量恢复 / 彻底删除都返回逐项结果（部分失败不影响其他条目）。数据隔离由
  // 每用户独立的 office.db 继承，路由不需要额外鉴权。
  router.get("/api/office/trash", (req, res) => {
    const rawApp = cleanText(req.query.app, 20);
    const app = rawApp ? normalizeTrashApp(rawApp) : undefined;
    if (rawApp && !app) return fail(res, 400, "bad_app", "app 必须是 docs / sheets / slides");
    const limit = normalizeTrashLimit(req.query.limit);
    const offset = normalizeTrashOffset(req.query.offset);
    const result = listTrash(db, { ...(app ? { app } : {}), limit, offset });
    res.json({ ok: true, ...result });
  });

  router.post("/api/office/trash/restore", (req, res) => {
    const parsed = parseTrashEntries(objectBody(req.body));
    if (!parsed.ok) return fail(res, 400, "bad_items", parsed.error);
    res.json(restoreTrash(db, parsed.entries));
  });

  router.delete("/api/office/trash/:app/:id", (req, res) => {
    const app = normalizeTrashApp(req.params.app);
    if (!app) return fail(res, 400, "bad_app", "app 必须是 docs / sheets / slides");
    res.json(deleteTrash(db, [{ app, id: req.params.id }]));
  });

  router.delete("/api/office/trash", (req, res) => {
    const rawApp = cleanText(req.query.app, 20);
    const rawId = cleanText(req.query.id, 80);
    if (rawApp || rawId) {
      if (!rawApp || !rawId) return fail(res, 400, "bad_items", "app 与 id 必须同时提供");
      const app = normalizeTrashApp(rawApp);
      if (!app) return fail(res, 400, "bad_app", "app 必须是 docs / sheets / slides");
      res.json(deleteTrash(db, [{ app, id: rawId }]));
      return;
    }
    const parsed = parseTrashEntries(objectBody(req.body));
    if (!parsed.ok) return fail(res, 400, "bad_items", parsed.error);
    res.json(deleteTrash(db, parsed.entries));
  });

  // ------------------------------------------------------------- app routes
  for (const app of OFFICE_APPS) {
    app.registerRoutes(router, context);
  }
}

/** Close the office DB of one user (used when a user is deleted / tests finish). */
export function closeOfficeStore(store: Store): void {
  closeOfficeDb(store);
}
