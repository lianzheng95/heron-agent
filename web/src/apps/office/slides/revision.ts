/**
 * 在线演示前端——乐观并发（revision）辅助。
 *
 * 服务端每个写操作都会递增 `revision`；客户端在写请求里可带
 * `expectedRevision`（body 或 `x-office-revision` 头）。若内容已被别的窗口 /
 * Agent 更新，服务端返回 **409**，前端据此重新拉取 deck、更新本地版本并提示
 * 「内容已在别处更新，已加载最新版本」，而不是用旧快照整份覆盖。
 *
 * 这里只放**纯函数**（不依赖 React），方便在 Node 测试中直接断言；编辑器与
 * 列表页共用同一套文案/判断逻辑，避免各写一份。
 */
import type { SaveState } from "./types";

/** 保存状态中文文案（含 Round 5 新增的「已刷新」）。 */
export const SAVE_STATE_LABEL: Record<SaveState, string> = {
  saved: "已保存",
  saving: "保存中…",
  dirty: "未保存",
  error: "保存失败",
  refreshed: "已刷新",
};

/** 409 冲突后统一提示：说明已重新加载，用户不会误以为自己的改动保存成功。 */
export const CONFLICT_NOTICE = "内容已在别处更新，已加载最新版本";

/** 前端历史/撤销栈在冲突重载后必须清空，避免把过期快照再写回去。 */
export const CONFLICT_HISTORY_RESET = true;

/** shared `request` 抛出的 ApiError 只保留 HTTP status；409 即 revision 冲突。 */
export function isRevisionConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  return (error as { status?: unknown }).status === 409;
}

/** 把任意输入规范成合法 revision（旧数据/缺字段回退 1，与数据库默认值一致）。 */
export function normalizeRevision(value: unknown): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 1 ? Math.trunc(numeric) : 1;
}

/**
 * 从写响应读取新 revision：优先顶层 `revision`，其次 `item.revision`。
 * 服务端两种都会返回，这里兼容旧响应/工具返回。
 */
export function revisionFromResponse(
  response: { revision?: unknown; item?: { revision?: unknown } | null } | null | undefined,
): number | undefined {
  if (!response) return undefined;
  if (response.revision !== undefined) return normalizeRevision(response.revision);
  if (response.item && typeof response.item === "object") return normalizeRevision(response.item.revision);
  return undefined;
}

/** 下一次整稿自动保存的请求体片段（没有已知版本时不带，保持 LWW 兼容）。 */
export function expectedRevisionPatch(revision: number | undefined): { expectedRevision?: number } {
  return typeof revision === "number" && revision >= 1 ? { expectedRevision: revision } : {};
}
