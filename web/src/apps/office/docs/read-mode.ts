/**
 * 在线文档「阅读态」（只读预览，Batch 16）前端纯逻辑。
 *
 * 阅读态是**纯前端 UI 状态**：不新增 HTTP 端点 / Agent 工具 / 数据字段，不写库、
 * 不发 PATCH、不改变 revision。它只影响编辑器渲染：
 *   - 隐藏格式栏 / 块控件（gutter、拖拽手柄、添加块按钮）/ 查找条 / 评论与版本面板 /
 *     评论输入框 / 保存状态，正文用 `StaticBlocks` 只读渲染（评论标记仍展示但不可编辑）；
 *   - 保留「返回编辑 / 导出 / 打印 / 演示 / 目录（大纲）」入口；
 *   - `Esc` 退出；URL 查询串 `?read=1` 让刷新后保持阅读态，返回编辑时移除该参数。
 *
 * 本模块只做纯函数（URL 查询串 / 状态迁移 / 徽标与提示文案），便于 Node 单测
 * （`tests/office-docs.test.ts` 直接 import 本文件）；浏览器副作用在 Editor 里完成。
 */

/** URL 查询参数名：`?read=1`。 */
export const READ_MODE_PARAM = "read";
/** 阅读态参数值。 */
export const READ_MODE_VALUE = "1";

/** 顶栏按钮文案：编辑态进入阅读态 / 阅读态返回编辑。 */
export const READ_MODE_ENTER_LABEL = "阅读态";
export const READ_MODE_EXIT_LABEL = "返回编辑";
/** 阅读态徽标文案（未锁定）/ 锁定只读徽标文案。 */
export const READ_MODE_BADGE_TEXT = "阅读态";
export const READ_MODE_LOCKED_BADGE_TEXT = "只读";
export const READ_MODE_LOCKED_BADGE_TITLE = "文档已锁定：阅读态为只读预览";
/** 阅读态顶部提示（未锁定）。 */
export const READ_MODE_NOTICE = "阅读态：正文只读预览，编辑工具条与评论输入已隐藏；按 Esc 或点「返回编辑」继续编辑。";
/** 阅读态 + 锁定文档：无权限编辑时的自动提示。 */
export const READ_MODE_LOCKED_NOTICE =
  "文档已锁定（只读）：阅读态不会修改正文，编辑入口已隐藏；解锁后返回编辑态即可继续修改。";
/** 阅读态点击评论标记时的提示（标记只读展示）。 */
export const READ_MODE_COMMENT_NOTICE = "阅读态下仅展示评论标记；返回编辑后可查看与回复评论。";

/** 解析 URL 查询串 / 哈希里的 `?read=1`：1 / true / yes / on 视为阅读态（大小写不敏感）。 */
export function parseReadMode(search: unknown): boolean {
  if (typeof search !== "string") return false;
  const raw = search.startsWith("?") ? search.slice(1) : search;
  if (!raw) return false;
  for (const part of raw.split("&")) {
    const equals = part.indexOf("=");
    const key = (equals >= 0 ? part.slice(0, equals) : part).trim();
    if (key !== READ_MODE_PARAM) continue;
    const value = equals >= 0 ? part.slice(equals + 1).trim().toLowerCase() : "";
    return value === READ_MODE_VALUE || value === "true" || value === "yes" || value === "on";
  }
  return false;
}

/** 计算应用阅读态后的查询串（保留其它参数与顺序；无参数时返回空串，不返回 `?`）。 */
export function withReadMode(search: unknown, read: boolean): string {
  const raw = typeof search === "string" ? (search.startsWith("?") ? search.slice(1) : search) : "";
  const parts: string[] = [];
  let replaced = false;
  if (raw) {
    for (const part of raw.split("&")) {
      if (!part) continue;
      const equals = part.indexOf("=");
      const key = (equals >= 0 ? part.slice(0, equals) : part).trim();
      if (key === READ_MODE_PARAM) {
        if (read && !replaced) {
          parts.push(`${READ_MODE_PARAM}=${READ_MODE_VALUE}`);
          replaced = true;
        }
        continue;
      }
      parts.push(part);
    }
  }
  if (read && !replaced) parts.push(`${READ_MODE_PARAM}=${READ_MODE_VALUE}`);
  return parts.length ? `?${parts.join("&")}` : "";
}

/**
 * 计算应用阅读态后的完整 URL（纯函数）：保留 pathname / 现有查询串 / hash，
 * 只增删 `read` 参数。编辑器用 `window.history.replaceState(null, "", next)` 写回。
 */
export function readModeHref(href: unknown, read: boolean): string {
  if (typeof href !== "string" || !href) return read ? `?${READ_MODE_PARAM}=${READ_MODE_VALUE}` : "";
  const hashIndex = href.indexOf("#");
  const hash = hashIndex >= 0 ? href.slice(hashIndex) : "";
  const beforeHash = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
  const queryIndex = beforeHash.indexOf("?");
  const pathname = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const search = queryIndex >= 0 ? beforeHash.slice(queryIndex) : "";
  return `${pathname}${withReadMode(search, read)}${hash}`;
}

/** 切换目标：传入明确值则用之，否则取反（按钮 / Esc / URL 三个入口共用）。 */
export function nextReadMode(read: boolean, explicit?: boolean): boolean {
  return typeof explicit === "boolean" ? explicit : !read;
}

/** 顶栏按钮文案。 */
export function readModeToggleLabel(read: boolean): string {
  return read ? `✏ ${READ_MODE_EXIT_LABEL}` : `👁 ${READ_MODE_ENTER_LABEL}`;
}

/** 阅读态徽标（锁定文档显示「只读」）；title 用于 hover 说明。 */
export function readModeBadge(locked: boolean): { text: string; title: string } {
  return locked
    ? { text: READ_MODE_LOCKED_BADGE_TEXT, title: READ_MODE_LOCKED_BADGE_TITLE }
    : { text: READ_MODE_BADGE_TEXT, title: READ_MODE_NOTICE };
}

/** 阅读态顶部提示：锁定文档显示「无权限编辑」自动提示，否则普通只读说明。 */
export function readModeNotice(locked: boolean): string {
  return locked ? READ_MODE_LOCKED_NOTICE : READ_MODE_NOTICE;
}

/** 阅读态是否仍需展示评论标记（只读展示；锁定 / 未锁定都一样）。 */
export function readModeShowsCommentPins(read: boolean): boolean {
  return read;
}
