/**
 * 幻灯片 / 元素评论（Batch 6）——前端纯函数与类型。
 *
 * 评论数据来自服务端独立表 `office_slide_comments`（不写 deck、不推进 revision），
 * 本模块不依赖 React / DOM，可直接被 node:test 加载：
 * - 线程排序 / 按页分组（按 deck 页序，未知页排最后）；
 * - 缩略图未解决角标计数、画布元素评论标记（全部解决后标记变灰）；
 * - 本地可见性过滤：页/元素被删除后即使还没重新拉取评论列表，也不会显示孤儿线程；
 * - 时间格式化（今天 / 本年 / 跨年）与页/元素定位文案。
 */
import type { DeckContent, SlideElement } from "./types";

/** 与服务端 `SlideComment` DTO 保持一致。 */
export interface SlideComment {
  id: string;
  deckId: string;
  slideId: string;
  elementId?: string;
  author: string;
  body: string;
  parentId?: string;
  resolved: boolean;
  /** Batch 13：评论图片附件（旧评论没有该字段）。 */
  attachments?: SlideCommentAttachment[];
  createdAt: string;
  updatedAt: string;
}

/** 评论线程：根评论 + 其直接回复（按时间升序，不支持多级回复）。 */
export interface SlideCommentThread extends SlideComment {
  replies: SlideComment[];
}

// ------------------------------------------- 评论图片附件（Batch 13）
// 与服务端 model.ts 的 MAX_COMMENT_ATTACHMENTS / MAX_COMMENT_ATTACHMENT_SIZE /
// COMMENT_ATTACHMENT_MIMES 保持一致；这里保持纯函数（无 React / DOM），上传走
// 共享端点 `/api/office/uploads`（FileReader → data URL 在面板组件里做）。

/** 单条评论最多图片附件数（与服务端一致）。 */
export const MAX_COMMENT_ATTACHMENTS = 4;
/** 单张评论图片附件大小上限（5MB，与服务端一致）。 */
export const MAX_COMMENT_ATTACHMENT_SIZE = 5 * 1024 * 1024;
/** 评论图片附件允许的 MIME（与上传端点一致）。 */
export const COMMENT_ATTACHMENT_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type SlideCommentAttachmentMime = (typeof COMMENT_ATTACHMENT_MIMES)[number];

/** 评论图片附件（Batch 13）：url 为 `/api/office/files/…` 本地图片地址。 */
export interface SlideCommentAttachment {
  url: string;
  mime: SlideCommentAttachmentMime;
  /** 解码后的字节数（1–5MB）。 */
  size: number;
  /** 展示名（≤200，仅用于缩略图 alt / title）。 */
  name: string;
}

/** 文件选择器 / input[type=file] 需要的最小元数据（jsdom 的 File 也满足）。 */
export interface CommentAttachmentFileMeta {
  name?: unknown;
  type?: unknown;
  size?: unknown;
}

/** 文件校验结果：失败时带可直接展示的中文提示。 */
export type CommentAttachmentValidation = { ok: true } | { ok: false; error: string };

/**
 * 评论发图前的本地校验（纯函数）：数量（含已选 ≤4）、类型（png/jpeg/webp/gif）、
 * 大小（>0 且 ≤5MB）。服务端仍会按真实文件再校验一次。
 */
export function validateCommentAttachmentFile(
  file: CommentAttachmentFileMeta,
  existingCount = 0,
): CommentAttachmentValidation {
  const count = Number.isFinite(existingCount) ? Math.max(0, Math.trunc(existingCount)) : 0;
  if (count >= MAX_COMMENT_ATTACHMENTS) {
    return { ok: false, error: `每条评论最多 ${MAX_COMMENT_ATTACHMENTS} 张图片` };
  }
  const mime = typeof file?.type === "string" ? file.type.trim().toLowerCase() : "";
  if (!(COMMENT_ATTACHMENT_MIMES as readonly string[]).includes(mime)) {
    return { ok: false, error: "只支持 png / jpeg / webp / gif 图片" };
  }
  const size = Number(file?.size);
  if (!Number.isFinite(size) || size <= 0) return { ok: false, error: "图片内容为空" };
  if (size > MAX_COMMENT_ATTACHMENT_SIZE) {
    return { ok: false, error: `单张图片不能超过 ${Math.round(MAX_COMMENT_ATTACHMENT_SIZE / 1024 / 1024)}MB` };
  }
  return { ok: true };
}

/**
 * 追加已上传的图片附件（纯函数，缩略图按上传顺序排列）：
 * 去重（同 url 只保留一份）、超过 {@link MAX_COMMENT_ATTACHMENTS} 的丢弃、非法项跳过。
 */
export function mergeCommentAttachments(
  current: readonly SlideCommentAttachment[],
  incoming: readonly SlideCommentAttachment[],
): SlideCommentAttachment[] {
  const next: SlideCommentAttachment[] = [];
  for (const item of current) {
    if (next.length >= MAX_COMMENT_ATTACHMENTS) break;
    if (item && typeof item.url === "string" && item.url) next.push(item);
  }
  for (const item of incoming) {
    if (next.length >= MAX_COMMENT_ATTACHMENTS) break;
    if (!item || typeof item.url !== "string" || !item.url) continue;
    if (next.some((entry) => entry.url === item.url)) continue;
    next.push(item);
  }
  return next;
}

/** 附件缩略图的展示名：清洗后的 name，缺省用 url 文件名。 */
export function commentAttachmentName(attachment: Pick<SlideCommentAttachment, "name" | "url">): string {
  const name = typeof attachment.name === "string" ? attachment.name.trim() : "";
  if (name) return name;
  const url = typeof attachment.url === "string" ? attachment.url : "";
  return url.slice(url.lastIndexOf("/") + 1) || "图片";
}

/** 附件大小的可读文案（缩略图 title / 预览层说明用）：`860KB` / `1.2MB`。 */
export function commentAttachmentSizeLabel(size: unknown): string {
  const bytes = Number(size);
  if (!Number.isFinite(bytes) || bytes <= 0) return "未知大小";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

/** 一条评论的附件总数（线程卡片 / Agent 摘要用）。 */
export function commentAttachmentCount(comment: { attachments?: readonly unknown[] }): number {
  return Array.isArray(comment.attachments) ? comment.attachments.length : 0;
}

/** 评论面板里的一页分组。 */
export interface CommentSlideGroup {
  slideId: string;
  /** 0 起的页下标；未知页为 -1。 */
  slideIndex: number;
  label: string;
  threads: SlideCommentThread[];
  /** 该页未解决的根评论数。 */
  unresolved: number;
}

/** 画布元素上的评论标记。 */
export interface ElementCommentMarker {
  elementId: string;
  /** 该元素上的根评论线程数。 */
  count: number;
  /** 该元素上的线程是否全部已解决（全解决 → 标记变灰）。 */
  resolved: boolean;
}

function slideOrderMap(slides: ReadonlyArray<{ id: string }>): Map<string, number> {
  return new Map(slides.map((slide, index) => [slide.id, index]));
}

/** 收集元素树里的全部 id（组合包含自身与子元素）。 */
export function slideElementIds(elements: readonly SlideElement[], into: Set<string> = new Set<string>()): Set<string> {
  for (const element of elements) {
    into.add(element.id);
    if (element.type === "group") slideElementIds(element.children, into);
  }
  return into;
}

function compareThreads(a: SlideCommentThread, b: SlideCommentThread, order: Map<string, number>): number {
  const indexA = order.get(a.slideId) ?? Number.MAX_SAFE_INTEGER;
  const indexB = order.get(b.slideId) ?? Number.MAX_SAFE_INTEGER;
  if (indexA !== indexB) return indexA - indexB;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 按「页顺序 → 创建时间 → id」排序评论线程（返回新数组，不修改入参）。 */
export function sortCommentThreads(
  threads: readonly SlideCommentThread[],
  slides: ReadonlyArray<{ id: string }>,
): SlideCommentThread[] {
  const order = slideOrderMap(slides);
  return [...threads].sort((a, b) => compareThreads(a, b, order));
}

/**
 * 本地可见性过滤：去掉页已不存在 / 评论关联元素已不存在的线程。
 * 编辑器删除页/元素时先本地改 deck、再等 800ms 自动保存，服务端随后级联清理；
 * 这里让 UI 在保存前就保持一致，不显示指向已删除内容的孤儿评论。
 */
export function visibleCommentThreads(threads: readonly SlideCommentThread[], deck: DeckContent): SlideCommentThread[] {
  const slideIds = new Set(deck.slides.map((slide) => slide.id));
  return threads.filter((thread) => {
    if (!slideIds.has(thread.slideId)) return false;
    if (!thread.elementId) return true;
    const slide = deck.slides.find((entry) => entry.id === thread.slideId);
    if (!slide) return false;
    return slideElementIds(slide.elements).has(thread.elementId);
  });
}

/** 按页分组（只返回有评论的页；按 deck 页序，未知页排最后）。 */
export function groupCommentsBySlide(
  threads: readonly SlideCommentThread[],
  slides: ReadonlyArray<{ id: string }>,
): CommentSlideGroup[] {
  const order = slideOrderMap(slides);
  const groups = new Map<string, CommentSlideGroup>();
  for (const thread of sortCommentThreads(threads, slides)) {
    const index = order.get(thread.slideId) ?? -1;
    const group = groups.get(thread.slideId) ?? {
      slideId: thread.slideId,
      slideIndex: index,
      label: index >= 0 ? `第 ${index + 1} 页` : `未知页（${thread.slideId}）`,
      threads: [],
      unresolved: 0,
    };
    group.threads.push(thread);
    if (!thread.resolved) group.unresolved += 1;
    groups.set(thread.slideId, group);
  }
  return [...groups.values()].sort((a, b) => {
    const indexA = order.get(a.slideId) ?? Number.MAX_SAFE_INTEGER;
    const indexB = order.get(b.slideId) ?? Number.MAX_SAFE_INTEGER;
    return indexA - indexB;
  });
}

/** 每页未解决根评论数（缩略图角标用；只包含有未解决评论的页）。 */
export function unresolvedCountBySlide(threads: readonly SlideCommentThread[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const thread of threads) {
    if (thread.resolved) continue;
    counts[thread.slideId] = (counts[thread.slideId] ?? 0) + 1;
  }
  return counts;
}

/** 全部未解决根评论数（顶栏「评论 N」与面板摘要）。 */
export function unresolvedRootCount(threads: readonly SlideCommentThread[]): number {
  return threads.filter((thread) => !thread.resolved).length;
}

/** 评论总条数（根评论 + 回复）。 */
export function commentCount(threads: readonly SlideCommentThread[]): number {
  return threads.reduce((sum, thread) => sum + 1 + thread.replies.length, 0);
}

/** 某页的缩略图角标：{ count: 未解决根评论数, resolved: 是否全部解决 }。 */
export function slideCommentBadge(
  threads: readonly SlideCommentThread[],
  slideId: string,
): { count: number; resolved: boolean } {
  const slideThreads = threads.filter((thread) => thread.slideId === slideId);
  return {
    count: slideThreads.filter((thread) => !thread.resolved).length,
    resolved: slideThreads.length > 0 && slideThreads.every((thread) => thread.resolved),
  };
}

/** 画布元素评论标记：按元素聚合根评论线程；全部解决 → resolved 为 true（标记变灰）。 */
export function elementCommentMarkers(
  threads: readonly SlideCommentThread[],
  slideId: string,
): Record<string, ElementCommentMarker> {
  const markers: Record<string, ElementCommentMarker> = {};
  for (const thread of threads) {
    if (thread.slideId !== slideId || !thread.elementId) continue;
    const marker = markers[thread.elementId] ?? { elementId: thread.elementId, count: 0, resolved: true };
    marker.count += 1;
    if (!thread.resolved) marker.resolved = false;
    markers[thread.elementId] = marker;
  }
  return markers;
}

/** 角标文本：超过 99 显示 99+。 */
export function commentBadgeText(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  return count > 99 ? "99+" : String(Math.trunc(count));
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** 评论时间：今天 HH:MM / 本年 MM-DD HH:MM / 跨年 YYYY-MM-DD HH:MM；非法值返回空串。 */
export function formatCommentTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return `今天 ${time}`;
  }
  const dateText =
    date.getFullYear() === now.getFullYear()
      ? `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
      : `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${dateText} ${time}`;
}

/** 线程定位文案：第 N 页 / 第 N 页 · 文本元素；未知页回退到 slideId。 */
export function commentLocationLabel(
  thread: Pick<SlideComment, "slideId" | "elementId">,
  slides: ReadonlyArray<{ id: string; elements: readonly SlideElement[] }>,
): string {
  const index = slides.findIndex((slide) => slide.id === thread.slideId);
  const page = index >= 0 ? `第 ${index + 1} 页` : `未知页（${thread.slideId}）`;
  if (!thread.elementId) return page;
  const slide = index >= 0 ? slides[index] : undefined;
  const element = slide ? findSlideElement(slide.elements, thread.elementId) : undefined;
  return `${page} · ${element ? elementCommentLabel(element) : "元素已删除"}`;
}

function findSlideElement(elements: readonly SlideElement[], elementId: string): SlideElement | undefined {
  for (const element of elements) {
    if (element.id === elementId) return element;
    if (element.type === "group") {
      const nested = findSlideElement(element.children, elementId);
      if (nested) return nested;
    }
  }
  return undefined;
}

/** 元素种类中文名（评论定位附带，便于面板区分）。 */
export function elementCommentLabel(element: SlideElement): string {
  switch (element.type) {
    case "text":
      return "文本";
    case "image":
      return "图片";
    case "shape":
      return "形状";
    case "table":
      return "表格";
    case "chart":
      return "图表";
    case "group":
      return "组合";
    default:
      return "元素";
  }
}

/** 面板线程标题（正文首行前 40 字，用于 title 提示）。 */
export function commentThreadTitle(thread: SlideCommentThread): string {
  return thread.body.replace(/\s+/g, " ").trim().slice(0, 40) || "（空评论）";
}
