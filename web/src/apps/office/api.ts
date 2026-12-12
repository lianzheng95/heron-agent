/**
 * Office Suite HTTP client.
 *
 * Thin wrappers over the shared `request` helper in `web/src/api.ts` so every
 * office call carries the same identity header, error shaping and download
 * handling (including the Electron save path) as the rest of Heron.
 */
import { downloadFile, request } from "../../api";
import type {
  OfficeAppId,
  OfficeCapabilities,
  OfficeFolder,
  OfficeItemSummary,
  OfficeOverview,
  OfficeSearchHit,
  OfficeTrashDeleteResponse,
  OfficeTrashItem,
  OfficeTrashListResponse,
  OfficeTrashRestoreResponse,
} from "./types";

const BASE = "/api/office";

export function officeUrl(path: string): string {
  return `${BASE}${path.startsWith("/") ? path : `/${path}`}`;
}

export async function officeGet<T>(path: string): Promise<T> {
  return request<T>(officeUrl(path));
}

async function officeSend<T>(path: string, method: "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown): Promise<T> {
  return request<T>(officeUrl(path), {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

export async function officePost<T>(path: string, body?: unknown): Promise<T> {
  return officeSend<T>(path, "POST", body);
}

export async function officePatch<T>(path: string, body?: unknown): Promise<T> {
  return officeSend<T>(path, "PATCH", body);
}

export async function officeDelete<T>(path: string, body?: unknown): Promise<T> {
  return officeSend<T>(path, "DELETE", body);
}

export async function officeDownloadFile(path: string, fallbackName: string): Promise<void> {
  await downloadFile(officeUrl(path), fallbackName);
}

// ------------------------------------------------------------ shared endpoints

export function getOfficeCapabilities(): Promise<OfficeCapabilities> {
  return officeGet<OfficeCapabilities>("/capabilities");
}

export function getOfficeOverview(): Promise<OfficeOverview> {
  return officeGet<OfficeOverview>("/overview");
}

/**
 * 套件首页聚合（Batch 12 / v0.27.0）：「最近打开 / 收藏」跨三个应用合并，
 * 各最多 5 条。旧服务端没有这两个字段时降级为空数组，套件外壳照常可用。
 */
export interface OfficeOverviewDigest {
  recent: OfficeItemSummary[];
  starred: OfficeItemSummary[];
}

export async function getOfficeOverviewDigest(): Promise<OfficeOverviewDigest> {
  const body = await officeGet<OfficeOverview & Partial<OfficeOverviewDigest>>("/overview");
  return {
    recent: Array.isArray(body.recent) ? body.recent : [],
    starred: Array.isArray(body.starred) ? body.starred : [],
  };
}

export async function searchOffice(query: string, limit = 20): Promise<OfficeSearchHit[]> {
  if (!query.trim()) return [];
  const body = await officeGet<{ ok: boolean; hits: OfficeSearchHit[] }>(
    `/search?q=${encodeURIComponent(query)}&limit=${limit}`,
  );
  return body.hits ?? [];
}

export async function listOfficeFolders(): Promise<OfficeFolder[]> {
  const body = await officeGet<{ ok: boolean; folders: OfficeFolder[] }>("/folders");
  return body.folders ?? [];
}

export async function createOfficeFolder(input: { name: string; parentId?: string }): Promise<OfficeFolder> {
  const body = await officePost<{ ok: boolean; folder: OfficeFolder }>("/folders", input);
  return body.folder;
}

export async function renameOfficeFolder(id: string, name: string): Promise<OfficeFolder> {
  const body = await officePatch<{ ok: boolean; folder: OfficeFolder }>(`/folders/${encodeURIComponent(id)}`, { name });
  return body.folder;
}

export async function deleteOfficeFolder(id: string): Promise<void> {
  await officeDelete(`/folders/${encodeURIComponent(id)}`);
}

// ------------------------------------------------------------- generic app CRUD

export async function listOfficeItems(app: OfficeAppId, options: { trashed?: boolean; folderId?: string } = {}): Promise<OfficeItemSummary[]> {
  const params = new URLSearchParams();
  if (options.trashed) params.set("trashed", "1");
  if (options.folderId) params.set("folder", options.folderId);
  const suffix = params.size ? `?${params.toString()}` : "";
  const body = await officeGet<{ ok: boolean; items: OfficeItemSummary[] }>(`/${app}${suffix}`);
  return body.items ?? [];
}

export async function createOfficeItem(app: OfficeAppId, input: Record<string, unknown>): Promise<{ id: string; item?: OfficeItemSummary }> {
  const body = await officePost<{ ok: boolean; id?: string; item?: OfficeItemSummary }>(`/${app}`, input);
  return { id: body.item?.id ?? body.id ?? "", item: body.item };
}

export async function patchOfficeItem(
  app: OfficeAppId,
  id: string,
  patch: Record<string, unknown>,
): Promise<OfficeItemSummary | undefined> {
  const body = await officePatch<{ ok: boolean; item?: OfficeItemSummary }>(`/${app}/${encodeURIComponent(id)}`, patch);
  return body.item;
}

export async function trashOfficeItem(app: OfficeAppId, id: string): Promise<void> {
  await officePost(`/${app}/${encodeURIComponent(id)}/trash`);
}

export async function restoreOfficeItem(app: OfficeAppId, id: string): Promise<void> {
  await officePost(`/${app}/${encodeURIComponent(id)}/restore`);
}

export async function deleteOfficeItem(app: OfficeAppId, id: string): Promise<void> {
  await officeDelete(`/${app}/${encodeURIComponent(id)}`);
}

// ------------------------------------------------- workbench → office bridge

export interface WorkbenchArtifactView {
  id: string;
  workbenchId: string;
  workbenchName?: string;
  name: string;
  kind: string;
  size: number;
  createdAt: string;
  importableAs: OfficeAppId | null;
}

export async function listImportableWorkbenchArtifacts(): Promise<WorkbenchArtifactView[]> {
  const body = await officeGet<{ ok: boolean; artifacts: WorkbenchArtifactView[] }>("/workbench-artifacts");
  return body.artifacts ?? [];
}

export async function importWorkbenchArtifact(
  artifactId: string,
  title?: string,
): Promise<{ app: OfficeAppId; id: string; title: string }> {
  const body = await officePost<{ ok: boolean; app: OfficeAppId; id: string; title: string }>("/workbench-import", {
    artifactId,
    ...(title ? { title } : {}),
  });
  return { app: body.app, id: body.id, title: body.title };
}

// ----------------------------------------------------------- cross-app trash

export interface OfficeTrashQuery {
  app?: OfficeAppId;
  limit?: number;
  offset?: number;
}

/** 合并三个应用的回收站（按 trashedAt 倒序分页，counts 为各应用全量计数）。 */
export async function listOfficeTrash(options: OfficeTrashQuery = {}): Promise<OfficeTrashListResponse> {
  const params = new URLSearchParams();
  if (options.app) params.set("app", options.app);
  if (typeof options.limit === "number") params.set("limit", String(options.limit));
  if (typeof options.offset === "number") params.set("offset", String(options.offset));
  const suffix = params.size ? `?${params.toString()}` : "";
  return officeGet<OfficeTrashListResponse>(`/trash${suffix}`);
}

/** 批量恢复的入参：`{app, id}` 列表。 */
export type OfficeTrashRef = Pick<OfficeTrashItem, "app" | "id">;

/** 批量恢复（部分失败不影响其他项）。 */
export async function restoreOfficeTrash(items: OfficeTrashRef[]): Promise<OfficeTrashRestoreResponse> {
  return officePost<OfficeTrashRestoreResponse>("/trash/restore", { items });
}

/** 批量彻底删除（不可逆，只接受回收站中的条目）。 */
export async function deleteOfficeTrash(items: OfficeTrashRef[]): Promise<OfficeTrashDeleteResponse> {
  return officeSend<OfficeTrashDeleteResponse>("/trash", "DELETE", { items });
}
