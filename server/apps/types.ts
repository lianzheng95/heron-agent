/**
 * Heron Office Suite — extensible first-party app contract.
 *
 * An "office app" is a self-contained productivity surface (online docs, online
 * sheets, online slides) that ships with:
 *
 *   1. HTTP routes under `/api/office/<app>`, mounted on the same per-user
 *      router that already carries identity (`x-user`), so data isolation is
 *      inherited instead of re-implemented;
 *   2. a plugin manifest whose tools are the Agent-facing API. Registering the
 *      plugin in `server/plugins/registry.ts` makes every tool hot-toggleable,
 *      auditable and budget-guarded through the existing tool gateway;
 *   3. search/stats hooks so the suite home and the cross-app search stay
 *      generic — adding another app must not touch the suite shell.
 *
 * Everything else (the suite shell, cross-app search, capabilities catalog,
 * folders / 云空间) is generic and lives in `registry.ts`.
 */
import type express from "express";
import type { Store } from "../store.js";
import type { ActivityEntry } from "../activity-journal.js";
import type { PluginManifest } from "../plugins/types.js";
import type { OfficeDb } from "./db.js";

export type OfficeAppId = "docs" | "sheets" | "slides";

/** A folder in the shared Heron Drive (云空间) tree. */
export interface OfficeFolder {
  id: string;
  name: string;
  parentId?: string;
  createdAt: string;
  updatedAt: string;
}

/** Cross-app list/search row. Every app maps its own entity into this shape. */
export interface OfficeItemSummary {
  id: string;
  app: OfficeAppId;
  title: string;
  icon?: string;
  starred: boolean;
  folderId?: string;
  createdAt: string;
  updatedAt: string;
  /** Optimistic-concurrency version; increments on every mutation. */
  revision: number;
  /** Short plain-text preview for list rows and global search. */
  preview?: string;
  /** App-specific metadata (e.g. docs word count, sheets tab count, slides page count). */
  meta?: Record<string, unknown>;
}

export interface OfficeSearchHit extends OfficeItemSummary {
  /** Highlightable snippet around the match. */
  snippet?: string;
}

export interface OfficeAppStats {
  total: number;
  starred: number;
  trashed: number;
  recent: OfficeItemSummary[];
}

export interface OfficeRouteContext {
  store: Store;
  db: OfficeDb;
  fail: (res: express.Response, status: number, code: string, error: string) => void;
  onActivity?: (entry: ActivityEntry, meta: { created: boolean; updated?: boolean }) => void;
}

export interface OfficeApp {
  id: OfficeAppId;
  /** 中文全称，如「在线文档」。 */
  label: string;
  /** 侧栏 / 标签用的短名，如「文档」。 */
  shortLabel: string;
  /** Emoji/glyph for the app tile. */
  icon: string;
  /** One-sentence product description. */
  description: string;
  /** Accent color used by the shell tile and empty states. */
  accent: string;
  /** Human- and Agent-readable endpoint catalog, surfaced by /api/office/capabilities. */
  api: string[];
  /** Mount the app's HTTP routes on the per-user router. */
  registerRoutes(router: express.Router, context: OfficeRouteContext): void;
  /** Agent-facing tools, exposed through the tool gateway when the plugin is on. */
  plugin: PluginManifest;
  /** Cross-app search hook. */
  search(db: OfficeDb, query: string, limit: number): OfficeSearchHit[];
  /** Suite home hook. */
  stats(db: OfficeDb): OfficeAppStats;
}
