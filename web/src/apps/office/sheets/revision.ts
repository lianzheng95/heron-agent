/**
 * 在线表格 — 乐观并发（revision）的前端纯逻辑。
 *
 * 服务端每个写请求都可能带 `expectedRevision`：版本过期时返回 409
 * `{ ok:false, code:"revision_conflict", revision:<actual> }`。编辑器需要：
 *   1. 判定 409（`ApiError.status === 409`），不再用旧 revision 重试；
 *   2. 把写响应里的新 revision 合并进本地状态，让连续操作始终带最新版本；
 *   3. 冲突后展示「已刷新」保存状态与中文提示。
 *
 * 这里只放不依赖 React/DOM 的函数，便于 node:test 直接单测。
 */

/** 写响应里携带 revision 的最小形状。 */
export interface RevisionCarrier {
  revision?: unknown;
}

/** 保存状态：已保存 / 保存中 / 保存失败 / 冲突后已刷新。 */
export type SheetSaveState = "saved" | "saving" | "error" | "refreshed";

/** 冲突后刷新成功时给用户的提示（Editor 的 notify 与面板共用）。 */
export const REVISION_CONFLICT_NOTICE = "内容已在别处更新，已加载最新版本";

/** 判定一个错误是否服务端乐观并发冲突（HTTP 409 / code revision_conflict）。 */
export function isRevisionConflictError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { status?: unknown; code?: unknown; message?: unknown };
  if (candidate.code === "revision_conflict") return true;
  if (candidate.status !== 409) return false;
  // 表格模块还有与 revision 无关的 409（工作表重名 duplicate_sheet）。
  // web 共享 request 只暴露 status + 服务端中文 message，因此用冲突文案再确认一次；
  // 没有 message 的 409 仍视为冲突（兼容调用方自造的 ApiError）。
  if (typeof candidate.message === "string" && candidate.message.length > 0) {
    return candidate.message.includes("已在别处更新") || candidate.message.includes("冲突");
  }
  return true;
}

/** 从写响应（或 item）里取服务端 revision；非法/缺失时保持当前值。 */
export function nextServerRevision(current: number, response: RevisionCarrier | undefined): number {
  const value = Number(response?.revision);
  if (Number.isFinite(value) && value > 0) return Math.trunc(value);
  return current;
}

/** 保存状态文案（状态栏 `sheets-save-state` 展示）。 */
export function saveStateText(state: SheetSaveState): string {
  if (state === "saving") return "保存中...";
  if (state === "error") return "保存失败";
  if (state === "refreshed") return "已刷新";
  return "已保存";
}
