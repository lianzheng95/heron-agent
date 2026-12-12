/**
 * 在线文档前端的乐观并发（revision）纯逻辑（Round 5）。
 *
 * 编辑器每次加载/保存后记录服务端返回的 `revision`，自动保存时把它作为
 * `expectedRevision` 回传；服务端发现版本过期会返回 409，此时浏览器不能
 * 再用旧版本覆盖，而是重新拉取最新内容并提示用户。
 *
 * 这里只放不依赖 React / DOM 的小函数，便于 node --test 直接覆盖。
 */

/** 与后端 `RevisionConflictError` 的 payload 对齐（前端只拿到 HTTP 状态 + 中文 error）。 */
export interface RevisionPayload {
  revision?: number;
  item?: { revision?: number };
}

/** 提示文案：冲突后已自动加载最新版本（错误样式显示）。 */
export const REVISION_CONFLICT_MESSAGE = "内容已在别处更新，已加载最新版本";

/**
 * 是否是乐观并发冲突：后端所有 revision 冲突都用 HTTP 409，
 * 前端 ApiError 保留了 status，因此无需再解析错误文案。
 */
export function isRevisionConflict(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { status?: unknown }).status === 409);
}

/**
 * 从写响应里取新 revision：优先顶层 `revision`，其次 `item.revision`；
 * 缺失或非法时保持上一次的版本，避免把客户端的期望值改成 NaN。
 */
export function revisionOf(payload: RevisionPayload | null | undefined, fallback: number): number {
  for (const value of [payload?.revision, payload?.item?.revision]) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 1) return Math.trunc(value);
  }
  return fallback;
}

/** 安全格式化版本号，用于顶栏小字显示（`v3`）。 */
export function formatRevision(revision: number): string {
  return Number.isFinite(revision) && revision >= 1 ? `v${Math.trunc(revision)}` : "v1";
}
