/**
 * Shared frontend contracts for the Heron Office Suite.
 *
 * These mirror the server payloads in `server/apps/types.ts`. App modules
 * (docs / sheets / slides) may extend them with app-specific content types,
 * but list/search/overview shapes stay identical so the suite shell never
 * branches on the app id.
 */

export type OfficeAppId = "docs" | "sheets" | "slides";

export interface OfficeItemSummary {
  id: string;
  app: OfficeAppId;
  title: string;
  icon?: string;
  starred: boolean;
  folderId?: string;
  createdAt: string;
  updatedAt: string;
  preview?: string;
  meta?: Record<string, unknown>;
}

export interface OfficeSearchHit extends OfficeItemSummary {
  snippet?: string;
}

export interface OfficeFolder {
  id: string;
  name: string;
  parentId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OfficeAppStats {
  total: number;
  starred: number;
  trashed: number;
  recent: OfficeItemSummary[];
}

export interface OfficeToolInfo {
  name: string;
  label: string;
  description: string;
  risk: "read" | "write" | "external" | "dangerous";
  parameters?: Record<string, unknown>;
}

export interface OfficeAppCapability {
  id: OfficeAppId;
  label: string;
  shortLabel: string;
  icon: string;
  description: string;
  accent: string;
  pluginId: string;
  api: string[];
  tools: OfficeToolInfo[];
}

export interface OfficeCapabilities {
  ok: boolean;
  suite: { id: string; name: string; version: number };
  apps: OfficeAppCapability[];
  sharedApi: string[];
  /** Tool names owned by the suite-core plugin (cross-app search, folders, catalog). */
  sharedTools?: string[];
  totalTools: number;
}

export interface OfficeOverviewApp extends Omit<OfficeAppCapability, "api" | "tools" | "pluginId"> {
  stats: OfficeAppStats;
}

export interface OfficeOverview {
  ok: boolean;
  suite: { id: string; name: string; version: number };
  apps: OfficeOverviewApp[];
  folders: OfficeFolder[];
}

// --------------------------------------------------------- cross-app trash

/** 跨应用回收站条目（`GET /api/office/trash`）。 */
export interface OfficeTrashItem {
  app: OfficeAppId;
  id: string;
  title: string;
  icon: string;
  /** 移入回收站的时间；旧数据缺失时服务端回退到 updatedAt。 */
  trashedAt: string;
  updatedAt: string;
  preview?: string;
  folderId?: string;
  meta?: Record<string, unknown>;
}

/** 回收站里每个应用的条目数（与当前筛选无关）。 */
export interface OfficeTrashCounts {
  docs: number;
  sheets: number;
  slides: number;
}

export interface OfficeTrashListResponse {
  ok: boolean;
  items: OfficeTrashItem[];
  /** 当前筛选下的总条数，用于分页。 */
  total: number;
  counts: OfficeTrashCounts;
}

export interface OfficeTrashFailure {
  app: string;
  id: string;
  error: string;
}

export interface OfficeTrashRestoreResponse {
  ok: boolean;
  restored: number;
  failed: OfficeTrashFailure[];
  items?: OfficeTrashItem[];
}

export interface OfficeTrashDeleteResponse {
  ok: boolean;
  deleted: number;
  failed: OfficeTrashFailure[];
  items?: OfficeTrashItem[];
}

/** Toast callback injected by the suite shell into every app surface. */
export type OfficeNotify = (message: string, kind?: "ok" | "error") => void;
