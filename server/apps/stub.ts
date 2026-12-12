/**
 * Scaffolding helper for a not-yet-implemented office app.
 *
 * The suite shell, plugin registration and Agent tool gateway are wired from
 * the registry, so a brand-new app can ship its contract first (list/create/
 * rename/star/trash/recycle-bin, generic search and stats) and grow its real
 * editor behind the same interface. The docs/sheets/slides apps replace this
 * helper with their full implementations; a future app can start here.
 */
import type express from "express";
import { nowIso, uid } from "../clock.js";
import type { OfficeDb } from "./db.js";
import type { OfficeApp, OfficeAppId, OfficeItemSummary, OfficeRouteContext, OfficeSearchHit } from "./types.js";
import type { PluginManifest } from "../plugins/types.js";
import { boolValue, cleanText, objectBody, snippetFor, textMatches } from "./util.js";

export interface StubAppOptions {
  id: OfficeAppId;
  label: string;
  shortLabel: string;
  icon: string;
  description: string;
  accent: string;
  table: string;
  api: string[];
  plugin: PluginManifest;
  /** Empty content document stored on create. */
  initialContent: unknown;
}

interface ItemRow {
  id: string;
  title: string;
  folder_id: string | null;
  icon: string | null;
  starred: number;
  trashed: number;
  trashed_at: string | null;
  revision: number;
  text_content: string;
  created_at: string;
  updated_at: string;
}

function summary(app: OfficeAppId, row: ItemRow): OfficeItemSummary {
  return {
    id: row.id,
    app,
    title: row.title,
    ...(row.icon ? { icon: row.icon } : {}),
    starred: row.starred === 1,
    ...(row.folder_id ? { folderId: row.folder_id } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: row.revision,
    ...(row.text_content ? { preview: row.text_content.slice(0, 120) } : {}),
  };
}

const LIST_LIMIT = 200;

export function createStubApp(options: StubAppOptions): OfficeApp {
  const { table, id: appId } = options;

  const find = (db: OfficeDb, id: string): ItemRow | undefined =>
    db.get<ItemRow>(
      `SELECT id, title, folder_id, icon, starred, trashed, trashed_at, revision, text_content, created_at, updated_at FROM ${table} WHERE id = ?`,
      id,
    );

  const list = (db: OfficeDb, trashed: boolean, limit = LIST_LIMIT): OfficeItemSummary[] =>
    db
      .all<ItemRow>(
        `SELECT id, title, folder_id, icon, starred, trashed, trashed_at, revision, text_content, created_at, updated_at FROM ${table} WHERE trashed = ? ORDER BY starred DESC, updated_at DESC LIMIT ?`,
        trashed ? 1 : 0,
        limit,
      )
      .map((row) => summary(appId, row));

  return {
    id: options.id,
    label: options.label,
    shortLabel: options.shortLabel,
    icon: options.icon,
    description: options.description,
    accent: options.accent,
    api: options.api,
    plugin: options.plugin,

    registerRoutes(router: express.Router, { db, fail }: OfficeRouteContext) {
      const base = `/api/office/${options.id}`;

      router.get(base, (req, res) => {
        const trashed = String(req.query.trashed ?? "") === "1" || req.query.trashed === "true";
        const folderId = cleanText(req.query.folder, 80) || undefined;
        let items = list(db, trashed);
        if (folderId) items = items.filter((item) => item.folderId === folderId);
        res.json({ ok: true, items, trashed });
      });

      router.post(base, (req, res) => {
        const body = objectBody(req.body);
        const now = nowIso();
        const title = cleanText(body.title, 200) || "未命名";
        const folderId = cleanText(body.folderId, 80) || null;
        const itemId = uid(options.id);
        db.run(
          `INSERT INTO ${table} (id, title, folder_id, icon, starred, trashed, trashed_at, content_json, text_content, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, NULL, ?, '', ?, ?)`,
          itemId,
          title,
          folderId,
          cleanText(body.icon, 8) || null,
          JSON.stringify(options.initialContent),
          now,
          now,
        );
        res.status(201).json({ ok: true, id: itemId, item: find(db, itemId) && summary(appId, find(db, itemId)!) });
      });

      router.get(`${base}/:id`, (req, res) => {
        const row = find(db, req.params.id);
        if (!row) return fail(res, 404, "not_found", "内容不存在");
        res.json({
          ok: true,
          item: { ...summary(appId, row), content: JSON.parse(row.text_content ? "{}" : "{}") },
        });
      });

      router.patch(`${base}/:id`, (req, res) => {
        const row = find(db, req.params.id);
        if (!row) return fail(res, 404, "not_found", "内容不存在");
        const body = objectBody(req.body);
        const title = cleanText(body.title, 200);
        const folderId =
          body.folderId === null || body.folderId === "" ? null : cleanText(body.folderId, 80) || row.folder_id;
        const starred = typeof body.starred === "boolean" ? (body.starred ? 1 : 0) : row.starred;
        db.run(
          `UPDATE ${table} SET title = ?, folder_id = ?, starred = ?, updated_at = ? WHERE id = ?`,
          title || row.title,
          folderId,
          starred,
          nowIso(),
          row.id,
        );
        res.json({ ok: true, item: summary(appId, find(db, row.id)!) });
      });

      router.post(`${base}/:id/trash`, (req, res) => {
        const row = find(db, req.params.id);
        if (!row) return fail(res, 404, "not_found", "内容不存在");
        const now = nowIso();
        db.run(`UPDATE ${table} SET trashed = 1, trashed_at = ?, updated_at = ? WHERE id = ?`, now, now, row.id);
        res.json({ ok: true });
      });

      router.post(`${base}/:id/restore`, (req, res) => {
        const row = find(db, req.params.id);
        if (!row) return fail(res, 404, "not_found", "内容不存在");
        db.run(`UPDATE ${table} SET trashed = 0, trashed_at = NULL, updated_at = ? WHERE id = ?`, nowIso(), row.id);
        res.json({ ok: true, item: summary(appId, find(db, row.id)!) });
      });

      router.delete(`${base}/:id`, (req, res) => {
        const row = find(db, req.params.id);
        if (!row) return fail(res, 404, "not_found", "内容不存在");
        if (row.trashed !== 1 && !boolValue(req.query.force)) {
          const now = nowIso();
          db.run(`UPDATE ${table} SET trashed = 1, trashed_at = ?, updated_at = ? WHERE id = ?`, now, now, row.id);
          res.json({ ok: true, trashed: true });
          return;
        }
        db.run(`DELETE FROM ${table} WHERE id = ?`, row.id);
        res.json({ ok: true, deleted: true });
      });
    },

    search(db: OfficeDb, query: string, limit: number): OfficeSearchHit[] {
      const rows = db.all<ItemRow>(
        `SELECT id, title, folder_id, icon, starred, trashed, trashed_at, revision, text_content, created_at, updated_at FROM ${table} WHERE trashed = 0 AND (title LIKE ? OR text_content LIKE ?) ORDER BY updated_at DESC LIMIT ?`,
        `%${query}%`,
        `%${query}%`,
        limit,
      );
      return rows
        .filter((row) => textMatches(row.title, query) || textMatches(row.text_content, query))
        .map((row) => ({
          ...summary(appId, row),
          snippet: snippetFor(`${row.title} ${row.text_content}`, query),
        }));
    },

    stats(db: OfficeDb) {
      return {
        total: db.count(table, "trashed = 0"),
        starred: db.count(table, "trashed = 0 AND starred = 1"),
        trashed: db.count(table, "trashed = 1"),
        recent: list(db, false, 6),
      };
    },
  };
}
