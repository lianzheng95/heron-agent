/**
 * 在线文档前端模型工具：块树操作、行内片段与 DOM 互转、字数统计。
 *
 * 服务端才是数据的最终真相；这里覆盖编辑器需要的本地变换（打字、拆分块、
 * 拖拽移动、撤销快照），所有变更都会在 800ms 内自动 PATCH 回服务端。
 */
import type {
  BlockType,
  CommentBodyPart,
  CommentMention,
  CommentMentionParse,
  CommentRichTextParse,
  DocBlock,
  DocComment,
  DocCommentAttachment,
  DocCommentRichSegment,
  DocContent,
  DocIconPosition,
  DocIconSize,
  DocMeta,
  DocOutlineEntry,
  DocTocEntry,
  Footnote,
  ImageAlign,
  ImageCommentRect,
  ImageCrop,
  ImageMask,
  InlineSpan,
  Mention,
  QuoteContainerStyle,
  Reminder,
  TableCellStyle,
  TocStyle,
} from "./types";
import { renderEquationHtml } from "./katex";

/** 分栏块栏数范围（与服务端 MAX_COLUMNS / MIN_COLUMNS 一致）。 */
export const MIN_COLUMNS = 2;
export const MAX_COLUMNS = 5;

/** 标题层级（Batch 15：H1–H6，与服务端 MAX_HEADING_LEVEL 一致）。 */
export const MAX_HEADING_LEVEL = 6;
export const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const;

/** 把任意输入收敛成 1–6 的整数标题层级（与服务端 clampHeadingLevel 一致）。 */
export function clampHeadingLevel(value: unknown): number {
  const numeric = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof numeric !== "number" || !Number.isFinite(numeric)) return 1;
  return Math.max(1, Math.min(MAX_HEADING_LEVEL, Math.trunc(numeric)));
}

/** 公式 / 图片 / 提及字段上限（与服务端 model.ts 一致，Batch 2）。 */
export const MAX_EQUATION_LATEX = 2_000;
export const DEFAULT_EQUATION_LATEX = "E = mc^2";
export const MAX_IMAGE_CAPTION = 300;
export const MAX_MENTION_TITLE = 200;
export const MAX_MENTION_NAME = 100;
/** 图片宽度预设（百分比，Batch 2）。 */
export const IMAGE_WIDTH_PRESETS = [25, 50, 75, 100] as const;
export const IMAGE_ALIGNS: readonly ImageAlign[] = ["left", "center", "right"];

/** 图片宽度百分比收敛到 1–100 的整数；非法 / 缺省返回 undefined（表示 100%）。 */
export function clampImageWidth(raw: unknown): number | undefined {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return Math.max(1, Math.min(100, Math.round(value)));
}

/** 图片对齐（默认居中；非法值回退 center）。 */
export function imageAlignOf(raw: unknown): ImageAlign {
  return raw === "left" || raw === "right" ? raw : "center";
}

// ------------------------------------------------------- 图片裁剪 / 蒙版（Batch 4）

export const IMAGE_MASKS: readonly ImageMask[] = ["rect", "rounded", "circle"];
export const IMAGE_MASK_LABELS: Record<ImageMask, string> = {
  rect: "矩形",
  rounded: "圆角",
  circle: "圆形",
};
export const MAX_IMAGE_CROP_EDGE = 90;
export const MAX_IMAGE_CROP_SUM = 90;

function clampCropEdge(raw: unknown): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(MAX_IMAGE_CROP_EDGE, Math.round(value)));
}

/** 裁剪规范化（与服务端 model.ts 同一套规则）：缺省边为 0、超限收缩、全 0 返回 undefined。 */
export function normalizeImageCrop(raw: unknown): ImageCrop | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  if (!["top", "right", "bottom", "left"].some((key) => key in value)) return undefined;
  const top = clampCropEdge(value.top);
  const bottom = clampCropEdge(value.bottom);
  const left = clampCropEdge(value.left);
  let right = clampCropEdge(value.right);
  if (left + right > MAX_IMAGE_CROP_SUM) right = Math.max(0, MAX_IMAGE_CROP_SUM - left);
  let topEdge = top;
  let bottomEdge = bottom;
  if (topEdge + bottomEdge > MAX_IMAGE_CROP_SUM) bottomEdge = Math.max(0, MAX_IMAGE_CROP_SUM - topEdge);
  if (!topEdge && !right && !bottomEdge && !left) return undefined;
  return { top: topEdge, right, bottom: bottomEdge, left };
}

/** 块上的裁剪（无效 / 全 0 视为无裁剪）。 */
export function imageCropOf(block: Pick<DocBlock, "crop"> | undefined): ImageCrop | undefined {
  return normalizeImageCrop(block?.crop);
}

/** 是否有实际裁剪。 */
export function hasImageCrop(block: Pick<DocBlock, "crop"> | undefined): boolean {
  return Boolean(imageCropOf(block));
}

/** 蒙版（非法值回退 rect）。 */
export function imageMaskOf(raw: unknown): ImageMask {
  return raw === "rounded" || raw === "circle" ? raw : "rect";
}

/** 单边滑杆的最大值：左右 / 上下合计 ≤90（另一侧已占用的部分要扣掉）。 */
export function cropEdgeMax(edge: "top" | "right" | "bottom" | "left", crop: ImageCrop): number {
  if (edge === "left") return MAX_IMAGE_CROP_SUM - crop.right;
  if (edge === "right") return MAX_IMAGE_CROP_SUM - crop.left;
  if (edge === "top") return MAX_IMAGE_CROP_SUM - crop.bottom;
  return MAX_IMAGE_CROP_SUM - crop.top;
}

/** 图片裁剪的展示样式（在线编辑器 + 只读渲染共用）。 */
export interface ImageCropStyles {
  frame: { width: string; maxWidth: string; display: "inline-block"; overflow: "hidden"; verticalAlign: "bottom"; lineHeight: number; clipPath?: string };
  inner: { width: string; marginLeft: string };
  img: { display: "block"; width: string; maxWidth: string; clipPath?: string };
}

export function imageCropStyles(block: Pick<DocBlock, "crop" | "mask" | "width">): ImageCropStyles | undefined {
  const crop = imageCropOf(block);
  const mask = imageMaskOf(block.mask);
  if (!crop && mask === "rect") return undefined;
  const width = `${clampImageWidth(block.width) ?? 100}%`;
  const frame: ImageCropStyles["frame"] = {
    width,
    maxWidth: "100%",
    display: "inline-block",
    overflow: "hidden",
    verticalAlign: "bottom",
    lineHeight: 0,
  };
  if (mask === "rounded") frame.clipPath = "inset(0 round 14px)";
  else if (mask === "circle") frame.clipPath = "circle(50%)";
  if (!crop) {
    return { frame, inner: { width: "100%", marginLeft: "0%" }, img: { display: "block", width: "100%", maxWidth: "100%" } };
  }
  const horizontal = Math.max(1, 100 - crop.left - crop.right);
  const innerWidth = (100 / horizontal) * 100;
  const offset = (crop.left / horizontal) * 100;
  return {
    frame,
    inner: { width: `${Math.round(innerWidth * 100) / 100}%`, marginLeft: `-${Math.round(offset * 100) / 100}%` },
    img: {
      display: "block",
      width: "100%",
      maxWidth: "none",
      clipPath: `inset(${crop.top}% 0 ${crop.bottom}% 0)`,
    },
  };
}

/** 裁剪的中文说明（工具条提示 / DOCX 说明复用）。 */
export function imageCropLabel(crop: ImageCrop | undefined): string {
  if (!crop) return "";
  return `上 ${crop.top}% 右 ${crop.right}% 下 ${crop.bottom}% 左 ${crop.left}%`;
}

// ------------------------------------------------- 文档 meta（锁定 / 图标，Batch 4）

export const DOC_ICON_SIZES: readonly DocIconSize[] = ["sm", "md", "lg"];
export const DOC_ICON_POSITIONS: readonly DocIconPosition[] = ["left", "top"];

/** 文档是否处于锁定只读态。 */
export function isContentLocked(content: DocContent | null | undefined): boolean {
  return content?.meta?.lock === true;
}

/** 图标尺寸（默认 md）。 */
export function iconSizeOf(content: DocContent | null | undefined): DocIconSize {
  const size = content?.meta?.iconSize;
  return size === "sm" || size === "lg" ? size : "md";
}

/** 图标位置（默认 left，即标题左侧）。 */
export function iconPositionOf(content: DocContent | null | undefined): DocIconPosition {
  return content?.meta?.iconPosition === "top" ? "top" : "left";
}

/** 设置 / 清除锁定标记（返回新的 meta，不改原对象）。 */
export function withDocLock(meta: DocMeta | undefined, locked: boolean): DocMeta | undefined {
  const next: DocMeta = { ...(meta ?? {}) };
  if (locked) next.lock = true;
  else delete next.lock;
  return Object.keys(next).length ? next : undefined;
}

/** 设置图标尺寸 / 位置（返回新的 meta）。 */
export function withIconPrefs(meta: DocMeta | undefined, patch: { iconSize?: DocIconSize; iconPosition?: DocIconPosition }): DocMeta | undefined {
  const next: DocMeta = { ...(meta ?? {}) };
  if (patch.iconSize) next.iconSize = patch.iconSize;
  if (patch.iconPosition) next.iconPosition = patch.iconPosition;
  return Object.keys(next).length ? next : undefined;
}

/** 公式 LaTeX：去控制字符、换行折叠为空格、截断 2000；空串返回 undefined。 */
export function clampLatex(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const latex = raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, MAX_EQUATION_LATEX);
  return latex || undefined;
}

/** 提及的展示文本（`@标题` / `@用户名`）。 */
export function mentionLabel(mention: Mention): string {
  return mention.kind === "doc" ? `@${mention.title}` : `@${mention.name}`;
}

/** 提及是否合法（与服务端 normalizeMention 的校验规则一致）。 */
export function isValidMention(mention: Mention): boolean {
  if (mention.kind === "doc") return /^[A-Za-z0-9_-]{1,80}$/.test(mention.id) && Boolean(mention.title.trim());
  return Boolean(mention.name.trim());
}

// ---------------------------------------------------- 评论 @提及（Batch 7 / 8）
//
// 评论正文是纯文本，@ 提及用占位 token 表达（`@{user:名字}` / `@{doc:id:标题}` /
// `@{all}`）。这里与服务端 `server/apps/docs/model.ts` 的解析 / 序列化 / 转义规则
// **逐条一致**（测试用同一组输入比对两边输出），前端负责输入菜单插入与胶囊渲染。

/** 评论正文上限（与服务端 MAX_COMMENT 一致，Batch 7 从 2000 提升到 4000）。 */
export const MAX_COMMENT = 4_000;
/** 单条评论最多识别的提及数（超出降级为纯文本）。 */
export const MAX_COMMENT_MENTIONS = 50;
/** @用户 展示名 / @文档 标题上限（与正文提及一致）。 */
export const MAX_COMMENT_MENTION_NAME = 100;
export const MAX_COMMENT_MENTION_TITLE = 200;
/** 单个 token 原始内容长度上限。 */
export const MAX_COMMENT_MENTION_TOKEN = 600;
/** `@` 之后允许继续输入的查询词长度上限。 */
export const MAX_COMMENT_MENTION_QUERY = 24;
const COMMENT_MENTION_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

/** 反转义 token 内容：`\x` → `x`。 */
function unescapeCommentMentionValue(raw: string): string {
  let out = "";
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (char === "\\" && index + 1 < raw.length) {
      out += raw[index + 1];
      index += 1;
    } else {
      out += char;
    }
  }
  return out;
}

/** 序列化 token 值：转义 `\` `}` `{` 空格与圆括号（与服务端一致）。 */
export function escapeCommentMentionValue(value: string): string {
  return value.replace(/[\\{} ()]/g, (char) => `\\${char}`);
}

/** 提及 → 正文占位 token。 */
export function serializeCommentMention(mention: CommentMention): string {
  if (mention.kind === "all") return "@{all}";
  if (mention.kind === "user") return `@{user:${escapeCommentMentionValue(mention.name)}}`;
  return `@{doc:${mention.id}:${escapeCommentMentionValue(mention.title)}}`;
}

function normalizeCommentMentionValue(raw: string, max: number): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function splitCommentMentionToken(raw: string): string[] {
  const parts: string[] = [];
  let current = "";
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (char === "\\" && index + 1 < raw.length) {
      current += char + raw[index + 1];
      index += 1;
      continue;
    }
    if (char === ":") {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

/** 解析单个 token 内容（`@{` 与 `}` 之间）；非法返回 undefined。 */
export function parseCommentMentionToken(raw: string): CommentMention | undefined {
  const parts = splitCommentMentionToken(raw);
  const kind = unescapeCommentMentionValue(parts[0] ?? "").trim().toLowerCase();
  if (kind === "all") {
    // Batch 8：@所有人 不接收参数；`@{all:}` 允许（空的尾随冒号），其它内容算非法。
    return parts.slice(1).join(":").trim() ? undefined : { kind: "all" };
  }
  if (kind === "user") {
    const name = normalizeCommentMentionValue(unescapeCommentMentionValue(parts.slice(1).join(":")), MAX_COMMENT_MENTION_NAME);
    return name ? { kind: "user", name } : undefined;
  }
  if (kind === "doc") {
    const id = unescapeCommentMentionValue(parts[1] ?? "").trim();
    const title = normalizeCommentMentionValue(
      unescapeCommentMentionValue(parts.slice(2).join(":")),
      MAX_COMMENT_MENTION_TITLE,
    );
    if (!COMMENT_MENTION_ID_RE.test(id) || !title) return undefined;
    return { kind: "doc", id, title };
  }
  return undefined;
}

/** 评论提及的可读文本（`@名字` / `@标题` / `@所有人`）。 */
export function commentMentionLabel(mention: CommentMention): string {
  if (mention.kind === "all") return "@所有人";
  return mention.kind === "doc" ? `@${mention.title}` : `@${mention.name}`;
}

/** 扫描正文：合法 token → mention 片段，非法 / 未闭合 / 超限 token 原样保留为文本。 */
function scanCommentBody(body: unknown): { parts: CommentBodyPart[]; invalid: number } {
  const source = typeof body === "string" ? body.replace(/\u0000/g, "").slice(0, MAX_COMMENT * 4) : "";
  const parts: CommentBodyPart[] = [];
  let invalid = 0;
  let mentionCount = 0;
  const pushText = (text: string): void => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && last.kind === "text") last.text += text;
    else parts.push({ kind: "text", text });
  };
  let index = 0;
  while (index < source.length) {
    const start = source.indexOf("@{", index);
    if (start < 0) {
      pushText(source.slice(index));
      break;
    }
    pushText(source.slice(index, start));
    let cursor = start + 2;
    let closed = -1;
    while (cursor < source.length) {
      const char = source[cursor]!;
      if (char === "\\") {
        cursor += 2;
        continue;
      }
      if (char === "}") {
        closed = cursor;
        break;
      }
      cursor += 1;
    }
    const tokenRaw = closed >= 0 ? source.slice(start + 2, closed) : "";
    if (closed < 0 || tokenRaw.length > MAX_COMMENT_MENTION_TOKEN) {
      pushText("@{");
      invalid += 1;
      index = start + 2;
      continue;
    }
    const mention = parseCommentMentionToken(tokenRaw);
    if (!mention || mentionCount >= MAX_COMMENT_MENTIONS) {
      pushText(source.slice(start, closed + 1));
      invalid += 1;
      index = closed + 1;
      continue;
    }
    mentionCount += 1;
    parts.push({ kind: "mention", mention });
    index = closed + 1;
  }
  return { parts, invalid };
}

/** 解析并规范化评论正文（与服务端 `parseCommentMentions` 同一规则）。 */
export function parseCommentMentions(body: unknown): CommentMentionParse {
  const { parts, invalid } = scanCommentBody(body);
  const mentions: CommentMention[] = [];
  const text = parts
    .map((part) => {
      if (part.kind === "text") return part.text;
      mentions.push(part.mention);
      return serializeCommentMention(part.mention);
    })
    .join("")
    .trim();
  return { text: text.length > MAX_COMMENT ? text.slice(0, MAX_COMMENT) : text, mentions, invalid };
}

/** 把评论正文拆成「纯文本 / 提及」片段（渲染胶囊用）。 */
export function commentBodyParts(body: unknown): CommentBodyPart[] {
  return scanCommentBody(body).parts;
}

/** 评论正文 → 纯文本（合法 token → `@名字` / `@标题`）。 */
export function commentMentionsToPlainText(body: unknown): string {
  return scanCommentBody(body)
    .parts.map((part) => (part.kind === "text" ? part.text : commentMentionLabel(part.mention)))
    .join("")
    .trim();
}

/**
 * 在评论文本里定位触发中的 `@` 查询：返回 `{start, end, query}`（`[start, end)` 是
 * 要被提及替换的区间）。光标前必须有未转义的 `@`，后面不能已经出现 `{` / `}` /
 * 换行，查询词 ≤ {@link MAX_COMMENT_MENTION_QUERY}。
 */
export function findCommentMentionTrigger(
  text: string,
  caret: number,
): { start: number; end: number; query: string } | null {
  if (typeof text !== "string") return null;
  const end = Number.isFinite(caret) ? Math.max(0, Math.min(text.length, Math.trunc(caret))) : text.length;
  const at = text.lastIndexOf("@", end - 1);
  if (at < 0) return null;
  if (at > 0 && text[at - 1] === "\\") return null;
  const query = text.slice(at + 1, end);
  if (query.includes("{") || query.includes("}") || /[\r\n]/.test(query) || query.length > MAX_COMMENT_MENTION_QUERY) return null;
  return { start: at, end, query };
}

/** 用提及替换触发区间（token 后按需补一个空格），返回新正文与光标位置（上限 4000）。 */
export function insertCommentMention(
  text: string,
  trigger: { start: number; end: number },
  mention: CommentMention,
): { text: string; caret: number } {
  const source = typeof text === "string" ? text : "";
  const start = Math.max(0, Math.min(source.length, Math.trunc(trigger.start) || 0));
  const end = Math.max(start, Math.min(source.length, Math.trunc(trigger.end) || 0));
  const before = source.slice(0, start);
  const after = source.slice(end);
  const token = serializeCommentMention(mention);
  // 后面紧跟空白 / 结尾时不重复补空格（避免出现两个空格）。
  const inserted = !after || /^\s/.test(after) ? token : `${token} `;
  const next = `${before}${inserted}${after}`.slice(0, MAX_COMMENT);
  return { text: next, caret: Math.min(next.length, before.length + inserted.length) };
}

// ------------------------------------------------ 评论图片附件（Batch 8）

/** 单条评论最多图片附件数（与服务端 MAX_COMMENT_ATTACHMENTS 一致）。 */
export const MAX_COMMENT_ATTACHMENTS = 4;
/** 单张评论图片附件大小上限（5MB，与服务端 MAX_COMMENT_ATTACHMENT_SIZE 一致）。 */
export const MAX_COMMENT_ATTACHMENT_SIZE = 5 * 1024 * 1024;
/** 评论图片附件允许的 MIME（与上传端点一致）。 */
export const COMMENT_ATTACHMENT_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type CommentAttachmentMime = (typeof COMMENT_ATTACHMENT_MIMES)[number];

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
 * 大小（>0 且 ≤5MB）。与 `MAX_COMMENT_ATTACHMENT_SIZE` / `COMMENT_ATTACHMENT_MIMES`
 * 和服务端保持一致；服务端仍会再校验一次（含真实文件读取）。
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
 * 「缩略图排序」= 选择顺序，不按名称 / 大小重排，保证用户看到的顺序与选择一致。
 */
export function mergeCommentAttachments(
  current: readonly DocCommentAttachment[],
  incoming: readonly DocCommentAttachment[],
): DocCommentAttachment[] {
  const next: DocCommentAttachment[] = [];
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
export function commentAttachmentName(attachment: Pick<DocCommentAttachment, "name" | "url">): string {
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

// ------------------------------------------------- 评论富文本（Batch 14）
//
// 与服务端 `server/apps/docs/model.ts` 的 `parseCommentRichText` **逐条同规则**（测试用同一组
// 输入比对两边输出）：受限 Markdown 子集（`**粗**` / `*斜*` / `~~删~~` / `` `代码` `` /
// `[文字](https://…)` / 换行）+ @提及 token；反斜杠转义；标记必须同行闭合；不做深层嵌套
// （格式内容里的其它标记按字面量保留，提及拆成独立片段）；非法链接 / 未闭合标记按纯文本。
// 前端只用这些片段生成 React 节点渲染，**不拼接 HTML / 不使用 dangerouslySetInnerHTML**。

/** 评论链接 URL 长度上限（与服务端 `MAX_COMMENT_LINK_URL` 一致）。 */
export const MAX_COMMENT_LINK_URL = 2048;
/** 评论原始输入长度上限（与服务端 `MAX_COMMENT_RAW` 一致）。 */
export const MAX_COMMENT_RAW = 8_000;

function isCommentRichEscapable(char: string): boolean {
  return (
    char === "\\" ||
    char === "*" ||
    char === "~" ||
    char === "`" ||
    char === "[" ||
    char === "]" ||
    char === "(" ||
    char === ")" ||
    char === "{" ||
    char === "}"
  );
}

/** 链接 URL 校验（仅 http/https、无空白 / 控制字符、≤2048）。 */
export function isCommentLinkUrl(url: string): boolean {
  if (url.length === 0 || url.length > MAX_COMMENT_LINK_URL) return false;
  if (!/^https?:\/\//i.test(url)) return false;
  return !/[\u0000-\u001f\u007f\s<>"'`]/.test(url);
}

function decodeCommentRichEscapes(raw: string): string {
  let out = "";
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (char === "\\" && index + 1 < raw.length && isCommentRichEscapable(raw[index + 1]!)) {
      out += raw[index + 1];
      index += 1;
      continue;
    }
    out += char;
  }
  return out;
}

/** 匹配 `@{…}` 提及 token（`start` 指向 `@`）；返回提及与结束位置。 */
function matchCommentRichMention(
  source: string,
  start: number,
): { mention: CommentMention; end: number } | undefined {
  if (source[start] !== "@" || source[start + 1] !== "{") return undefined;
  let cursor = start + 2;
  let closed = -1;
  while (cursor < source.length) {
    const char = source[cursor]!;
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === "}") {
      closed = cursor;
      break;
    }
    cursor += 1;
  }
  if (closed < 0) return undefined;
  const tokenRaw = source.slice(start + 2, closed);
  if (tokenRaw.length > MAX_COMMENT_MENTION_TOKEN) return undefined;
  const mention = parseCommentMentionToken(tokenRaw);
  if (!mention) return undefined;
  return { mention, end: closed + 1 };
}

/** 同一行内找第一个未转义标记（换行返回 -1）。 */
function findCommentRichClosing(source: string, from: number, token: string): number {
  let cursor = from;
  while (cursor < source.length) {
    const char = source[cursor]!;
    if (char === "\n") return -1;
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (source.startsWith(token, cursor)) return cursor;
    cursor += 1;
  }
  return -1;
}

/** 格式片段内容拆分：解码转义 + 提及 token 拆成独立片段（不再解析其它标记）。 */
function splitCommentRichContent(raw: string): Array<{ text?: string; mention?: CommentMention }> {
  const pieces: Array<{ text?: string; mention?: CommentMention }> = [];
  let buffer = "";
  const flushText = (): void => {
    if (!buffer) return;
    const last = pieces[pieces.length - 1];
    if (last && last.text !== undefined) last.text += buffer;
    else pieces.push({ text: buffer });
    buffer = "";
  };
  let index = 0;
  while (index < raw.length) {
    const char = raw[index]!;
    if (char === "\\" && index + 1 < raw.length && isCommentRichEscapable(raw[index + 1]!)) {
      buffer += raw[index + 1];
      index += 2;
      continue;
    }
    if (char === "@" && raw[index + 1] === "{") {
      const match = matchCommentRichMention(raw, index);
      if (match) {
        flushText();
        pieces.push({ mention: match.mention });
        index = match.end;
        continue;
      }
    }
    buffer += char;
    index += 1;
  }
  flushText();
  return pieces;
}

type CommentRichLinkMatch =
  | { ok: true; text: string; url: string; end: number }
  | { ok: false; literal: string; end: number }
  | undefined;

function matchCommentRichLink(source: string, start: number): CommentRichLinkMatch {
  if (source[start] !== "[") return undefined;
  let cursor = start + 1;
  let bracket = -1;
  while (cursor < source.length) {
    const char = source[cursor]!;
    if (char === "\n") return undefined;
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === "[") return undefined;
    if (char === "]") {
      bracket = cursor;
      break;
    }
    cursor += 1;
  }
  if (bracket < 0 || source[bracket + 1] !== "(") return undefined;
  const display = decodeCommentRichEscapes(source.slice(start + 1, bracket));
  cursor = bracket + 2;
  let paren = -1;
  while (cursor < source.length) {
    const char = source[cursor]!;
    if (char === "\n") break;
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === ")") {
      paren = cursor;
      break;
    }
    cursor += 1;
  }
  if (paren < 0) return { ok: false, literal: source.slice(start, bracket + 2), end: bracket + 2 };
  const literal = source.slice(start, paren + 1);
  const url = source.slice(bracket + 2, paren).trim();
  if (!display.trim() || !isCommentLinkUrl(url)) return { ok: false, literal, end: paren + 1 };
  return { ok: true, text: display, url, end: paren + 1 };
}

function pushCommentRichFormatted(
  segments: DocCommentRichSegment[],
  content: string,
  kind: "bold" | "italic" | "strike",
): boolean {
  const pieces = splitCommentRichContent(content);
  const hasContent = pieces.some(
    (piece) => piece.mention !== undefined || (piece.text !== undefined && piece.text.length > 0),
  );
  if (!hasContent) return false;
  for (const piece of pieces) {
    if (piece.mention) {
      segments.push({ kind: "mention", text: commentMentionLabel(piece.mention), mention: piece.mention });
    } else if (piece.text) {
      segments.push({ kind, text: piece.text });
    }
  }
  return true;
}

function scanCommentRichSegments(source: string): { segments: DocCommentRichSegment[]; invalid: number } {
  const segments: DocCommentRichSegment[] = [];
  let invalid = 0;
  let mentionCount = 0;
  let buffer = "";
  const flushText = (): void => {
    if (!buffer) return;
    const last = segments[segments.length - 1];
    if (last && last.kind === "text") last.text += buffer;
    else segments.push({ kind: "text", text: buffer });
    buffer = "";
  };
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    if (char === "\\" && index + 1 < source.length && isCommentRichEscapable(source[index + 1]!)) {
      buffer += source[index + 1];
      index += 2;
      continue;
    }
    if (char === "@" && source[index + 1] === "{") {
      const match = matchCommentRichMention(source, index);
      if (match && mentionCount < MAX_COMMENT_MENTIONS) {
        flushText();
        segments.push({ kind: "mention", text: commentMentionLabel(match.mention), mention: match.mention });
        mentionCount += 1;
        index = match.end;
        continue;
      }
      buffer += char;
      index += 1;
      continue;
    }
    if (char === "*" && source[index + 1] === "*") {
      const close = findCommentRichClosing(source, index + 2, "**");
      if (close > index + 2) {
        flushText();
        if (pushCommentRichFormatted(segments, source.slice(index + 2, close), "bold")) {
          index = close + 2;
          continue;
        }
      }
      invalid += 1;
      buffer += "**";
      index += 2;
      continue;
    }
    if (char === "~" && source[index + 1] === "~") {
      const close = findCommentRichClosing(source, index + 2, "~~");
      if (close > index + 2) {
        flushText();
        if (pushCommentRichFormatted(segments, source.slice(index + 2, close), "strike")) {
          index = close + 2;
          continue;
        }
      }
      invalid += 1;
      buffer += "~~";
      index += 2;
      continue;
    }
    if (char === "`") {
      const close = findCommentRichClosing(source, index + 1, "`");
      if (close > index + 1) {
        flushText();
        segments.push({ kind: "code", text: source.slice(index + 1, close) });
        index = close + 1;
        continue;
      }
      invalid += 1;
      buffer += "`";
      index += 1;
      continue;
    }
    if (char === "[") {
      const link = matchCommentRichLink(source, index);
      if (link) {
        flushText();
        if (link.ok) {
          segments.push({ kind: "link", text: link.text, url: link.url });
          index = link.end;
          continue;
        }
        invalid += 1;
        buffer += link.literal;
        index = link.end;
        continue;
      }
      buffer += char;
      index += 1;
      continue;
    }
    if (char === "*") {
      const next = source[index + 1];
      if (next === undefined || /\s/.test(next)) {
        buffer += char;
        index += 1;
        continue;
      }
      const close = findCommentRichClosing(source, index + 1, "*");
      if (close > index + 1) {
        flushText();
        if (pushCommentRichFormatted(segments, source.slice(index + 1, close), "italic")) {
          index = close + 1;
          continue;
        }
      }
      invalid += 1;
      buffer += char;
      index += 1;
      continue;
    }
    buffer += char;
    index += 1;
  }
  flushText();
  return { segments, invalid };
}

/** 片段纯文本可见长度（mention 用 `@名字` 标签长度；Markdown 标记不计）。 */
export function commentRichTextLength(segments: readonly DocCommentRichSegment[]): number {
  let length = 0;
  for (const segment of segments) length += segment.text.length;
  return length;
}

/**
 * 解析并规范化评论富文本（与服务端 `parseCommentRichText` 同一规则）：
 * 返回 Markdown 原文 `text`、渲染片段 `segments`、提及 `mentions` 与降级构造数 `invalid`。
 */
export function parseCommentRichText(body: unknown): CommentRichTextParse {
  const mentionScan = scanCommentBody(body);
  let source = mentionScan.parts
    .map((part) => (part.kind === "mention" ? serializeCommentMention(part.mention) : part.text))
    .join("")
    .replace(/\u0000/g, "")
    .trim();
  if (source.length > MAX_COMMENT * 2) source = source.slice(0, MAX_COMMENT * 2);
  let parsed = scanCommentRichSegments(source);
  let plainLength = commentRichTextLength(parsed.segments);
  let guard = 0;
  while (plainLength > MAX_COMMENT && source.length > 0 && guard < 8) {
    const overflow = plainLength - MAX_COMMENT;
    source = source.slice(0, Math.max(1, source.length - overflow)).trimEnd();
    parsed = scanCommentRichSegments(source);
    plainLength = commentRichTextLength(parsed.segments);
    guard += 1;
  }
  if (plainLength > MAX_COMMENT) {
    source = source.slice(0, MAX_COMMENT);
    parsed = scanCommentRichSegments(source);
  }
  const mentions: CommentMention[] = [];
  for (const segment of parsed.segments) {
    if (segment.mention) mentions.push(segment.mention);
  }
  return { text: source.trim(), segments: parsed.segments, mentions, invalid: mentionScan.invalid + parsed.invalid };
}

/** 评论富文本 → 纯文本（@提及转 `@名字` / `@标题` / `@所有人`，格式标记剥掉）。 */
export function commentRichTextToPlainText(body: unknown): string {
  return parseCommentRichText(body)
    .segments.map((segment) => segment.text)
    .join("")
    .trim();
}

// ------------------------------------- 评论格式工具条 / 统计（Batch 14）

/** 评论输入框格式工具条动作。 */
export type CommentFormatAction = "bold" | "italic" | "strike" | "code" | "link";

/** 格式工具条按钮元数据（B / I / S / 代码 / 链接；作用于 textarea 选区，纯前端插入标记）。 */
export const COMMENT_FORMAT_ACTIONS: ReadonlyArray<{
  action: CommentFormatAction;
  label: string;
  title: string;
  testId: string;
}> = [
  { action: "bold", label: "B", title: "加粗（**文字**）", testId: "doc-comment-fmt-bold" },
  { action: "italic", label: "I", title: "斜体（*文字*）", testId: "doc-comment-fmt-italic" },
  { action: "strike", label: "S", title: "删除线（~~文字~~）", testId: "doc-comment-fmt-strike" },
  { action: "code", label: "</>", title: "行内代码（`文字`）", testId: "doc-comment-fmt-code" },
  { action: "link", label: "🔗", title: "链接（[文字](https://…)）", testId: "doc-comment-fmt-link" },
];

/** 空选区时各动作插入的占位文字（选中占位文字方便直接改写）。 */
const COMMENT_FORMAT_PLACEHOLDER: Record<CommentFormatAction, string> = {
  bold: "粗体",
  italic: "斜体",
  strike: "删除线",
  code: "代码",
  link: "链接文字",
};

const COMMENT_INLINE_MARKERS: Record<"bold" | "italic" | "strike" | "code", string> = {
  bold: "**",
  italic: "*",
  strike: "~~",
  code: "`",
};

/** 应用格式工具条动作的结果：新正文 + 新选区（[selectionStart, selectionEnd)）。 */
export interface CommentFormatResult {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

/**
 * 对 textarea 选区应用评论格式（纯函数）：
 * - B / I / S / 代码：有选区时用对应标记包裹（已包裹同一标记时再点一次 = 取消 = 去标记）；
 *   空选区插入「标记 + 占位文字 + 标记」并选中占位文字；
 * - 链接：有选区时生成 `[选区](https://)` 并选中 URL 占位，空选区生成 `[链接文字](https://)`；
 * - 原始输入长度 ≤ {@link MAX_COMMENT_RAW}（超出截断，与服务端一致；可见长度由
 *   {@link commentRichTextStats} 单独按 4000 提示），选区被 clamp 到结果范围内。
 */
export function applyCommentFormat(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  action: CommentFormatAction,
): CommentFormatResult {
  const source = typeof text === "string" ? text : "";
  const clamp = (value: unknown, fallback: number): number =>
    Math.max(0, Math.min(source.length, Number.isFinite(value) ? Math.trunc(Number(value)) : fallback));
  // 选区方向随意（textarea 正常情况下 start ≤ end；纯函数对乱序 / 越界输入做收敛）。
  const rawStart = clamp(selectionStart, 0);
  const rawEnd = clamp(selectionEnd, rawStart);
  const start = Math.min(rawStart, rawEnd);
  const end = Math.max(rawStart, rawEnd);
  const selected = source.slice(start, end);
  const cap = (value: string): string => value.slice(0, MAX_COMMENT_RAW);
  if (action === "link") {
    if (selected) {
      const inserted = `[${selected}](https://)`;
      const urlStart = start + selected.length + 3;
      const result = cap(`${source.slice(0, start)}${inserted}${source.slice(end)}`);
      return { text: result, selectionStart: Math.min(urlStart, result.length), selectionEnd: Math.min(urlStart + 8, result.length) };
    }
    const placeholder = COMMENT_FORMAT_PLACEHOLDER.link;
    const inserted = `[${placeholder}](https://)`;
    const result = cap(`${source.slice(0, start)}${inserted}${source.slice(end)}`);
    return { text: result, selectionStart: start + 1, selectionEnd: Math.min(start + 1 + placeholder.length, result.length) };
  }
  const marker = COMMENT_INLINE_MARKERS[action];
  // 再点一次取消：选区外侧正好是同一标记（`**|选中|**`）→ 去掉两侧标记。
  if (start >= marker.length && source.slice(start - marker.length, start) === marker && source.slice(end, end + marker.length) === marker) {
    const result = cap(`${source.slice(0, start - marker.length)}${selected}${source.slice(end + marker.length)}`);
    return { text: result, selectionStart: start - marker.length, selectionEnd: Math.min(start - marker.length + selected.length, result.length) };
  }
  if (selected) {
    const result = cap(`${source.slice(0, start)}${marker}${selected}${marker}${source.slice(end)}`);
    return { text: result, selectionStart: start + marker.length, selectionEnd: Math.min(end + marker.length, result.length) };
  }
  const placeholder = COMMENT_FORMAT_PLACEHOLDER[action];
  const inserted = `${marker}${placeholder}${marker}`;
  const result = cap(`${source.slice(0, start)}${inserted}${source.slice(end)}`);
  return {
    text: result,
    selectionStart: start + marker.length,
    selectionEnd: Math.min(start + marker.length + placeholder.length, result.length),
  };
}

/** 评论草稿统计（词条工具条 / 字数提示用，纯函数）。 */
export interface CommentRichTextStats {
  /** 纯文本可见字符数（≤ MAX_COMMENT）。 */
  chars: number;
  /** 片段数（text/bold/italic/strike/code/link/mention 合计）。 */
  segments: number;
  paragraphs: number;
  bold: number;
  italic: number;
  strike: number;
  code: number;
  links: number;
  mentions: number;
  /** 降级为纯文本的构造数。 */
  invalid: number;
}

/** 统计评论草稿的富文本结构（供输入框字数 / 格式提示；纯函数）。 */
export function commentRichTextStats(text: unknown): CommentRichTextStats {
  const parsed = parseCommentRichText(text);
  const stats: CommentRichTextStats = {
    chars: commentRichTextLength(parsed.segments),
    segments: parsed.segments.length,
    paragraphs: 1,
    bold: 0,
    italic: 0,
    strike: 0,
    code: 0,
    links: 0,
    mentions: 0,
    invalid: parsed.invalid,
  };
  for (const segment of parsed.segments) {
    if (segment.kind === "bold") stats.bold += 1;
    else if (segment.kind === "italic") stats.italic += 1;
    else if (segment.kind === "strike") stats.strike += 1;
    else if (segment.kind === "code") stats.code += 1;
    else if (segment.kind === "link") stats.links += 1;
    else if (segment.kind === "mention") stats.mentions += 1;
    if (segment.kind === "text") stats.paragraphs += segment.text.split("\n").length - 1;
  }
  return stats;
}

/**
 * 评论是否可编辑：作者是当前本地用户，或作者是旧数据的默认值「我」（单机本地版所有评论
 * 都属于当前用户；服务端不再额外校验作者，与评论删除 / 解决一致）。
 */
export function canEditComment(
  comment: Pick<DocComment, "author"> | undefined,
  currentUser: string | null | undefined,
): boolean {
  const author = typeof comment?.author === "string" ? comment.author.trim() : "";
  if (!author) return false;
  if (author === "我") return true;
  const me = typeof currentUser === "string" ? currentUser.trim() : "";
  return Boolean(me) && author === me;
}

// ------------------------------------------------------ footnotes (Batch 5)

/** 单个脚注正文上限（与服务端 MAX_FOOTNOTE_TEXT 一致）。 */
export const MAX_FOOTNOTE_TEXT = 500;
/** 单文档脚注数量上限。 */
export const MAX_FOOTNOTES = 500;

/** 脚注 id 只允许 1–80 位字母/数字/下划线/连字符；非法返回 undefined。 */
export function sanitizeFootnoteId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim();
  return /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : undefined;
}

/** 规范化脚注：text 去首尾空白后必须非空；id 缺失/非法时生成新的 `fn_…`。 */
export function normalizeFootnote(raw: unknown): Footnote | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const text = typeof value.text === "string" ? value.text.trim().slice(0, MAX_FOOTNOTE_TEXT) : "";
  if (!text) return undefined;
  const id = sanitizeFootnoteId(value.id) ?? newId("fn");
  return { id: id.startsWith("fn_") ? id : `fn_${id}`, text };
}

/** 编号后的脚注条目（按正文出现顺序，1 基）。 */
export interface DocFootnote {
  number: number;
  id: string;
  text: string;
}

/** 文档脚注编号表：正文上标与文档末尾脚注区共用。 */
export interface FootnoteNumbering {
  byId: Map<string, number>;
  list: DocFootnote[];
}

/**
 * 按阅读顺序收集脚注（与服务端 model.ts 的 collectFootnotes 同一规则）：
 * 块内 spans → 折叠块子块 → 分栏栏内块；同一 id 只编号一次，最多 500 条。
 */
export function footnoteNumbering(content: DocContent | DocBlock[] | null | undefined): FootnoteNumbering {
  const blocks = Array.isArray(content) ? content : content?.blocks ?? [];
  const byId = new Map<string, number>();
  const list: DocFootnote[] = [];
  const visit = (items: DocBlock[]) => {
    for (const block of items) {
      for (const span of block.spans ?? []) {
        const footnote = span.footnote;
        if (!footnote || byId.has(footnote.id) || list.length >= MAX_FOOTNOTES) continue;
        const number = list.length + 1;
        byId.set(footnote.id, number);
        list.push({ number, id: footnote.id, text: footnote.text });
      }
      if (block.children?.length) visit(block.children);
      if (block.columns?.length) for (const column of block.columns) visit(column);
    }
  };
  visit(blocks);
  return { byId, list };
}

/** 在字符偏移处插入一个零宽特殊 span（公式 / 脚注 / 提醒共用）。 */
function insertSpecialInSpans(spans: InlineSpan[], offset: number, special: InlineSpan): InlineSpan[] {
  const result: InlineSpan[] = [];
  let cursor = 0;
  let inserted = false;
  for (const span of spans) {
    const length = span.text.length;
    if (!inserted && offset < cursor + length) {
      result.push(special);
      inserted = true;
    }
    result.push({ ...span });
    cursor += length;
  }
  if (!inserted) result.push(special);
  return trimSpans(result);
}

/** 在光标处插入脚注：返回新 spans；空正文返回原 spans（调用方保留弹层）。 */
export function insertFootnoteInSpans(
  spans: InlineSpan[],
  offset: number,
  text: string,
  id = newId("fn"),
): InlineSpan[] {
  const clean = text.trim().slice(0, MAX_FOOTNOTE_TEXT);
  if (!clean) return trimSpans(spans);
  return insertSpecialInSpans(spans, offset, { text: "", footnote: { id, text: clean } });
}

/** 修改脚注正文（按 id 匹配第一个）；text 为空则删除该脚注标记。 */
export function updateFootnoteInSpans(spans: InlineSpan[], id: string, text: string): InlineSpan[] {
  const clean = text.trim().slice(0, MAX_FOOTNOTE_TEXT);
  const result: InlineSpan[] = [];
  let replaced = false;
  for (const span of spans) {
    if (!replaced && span.footnote?.id === id) {
      replaced = true;
      if (clean) result.push({ ...span, footnote: { ...span.footnote, text: clean } });
      continue;
    }
    result.push({ ...span });
  }
  return trimSpans(result);
}

/** 删除脚注标记（按 id 匹配第一个）。 */
export function removeFootnoteInSpans(spans: InlineSpan[], id: string): InlineSpan[] {
  return updateFootnoteInSpans(spans, id, "");
}

// ------------------------------------------------------- reminders (Batch 5)

/** 提醒说明文字上限（与服务端 MAX_REMINDER_TEXT 一致）。 */
export const MAX_REMINDER_TEXT = 200;
/** 提醒时间最远可设到「未来 10 年」。 */
export const REMINDER_MAX_FUTURE_YEARS = 10;
/** 提醒时间允许的最早年份。 */
export const REMINDER_MIN_YEAR = 2_000;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** Date → 本地墙钟 ISO 分钟串 `YYYY-MM-DDTHH:mm`（与 datetime-local / Markdown 一致）。 */
export function formatReminderAt(value: Date | number): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 规范化提醒时间：可解析、年份 ≥2000、不晚于「当前 +10 年」；过去时间允许。 */
export function sanitizeReminderAt(value: unknown, nowMs: number = Date.now()): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const time = Date.parse(value.trim());
  if (!Number.isFinite(time)) return undefined;
  const date = new Date(time);
  if (date.getFullYear() < REMINDER_MIN_YEAR) return undefined;
  const maxFuture = nowMs + REMINDER_MAX_FUTURE_YEARS * 365.25 * 24 * 60 * 60 * 1_000;
  if (time > maxFuture) return undefined;
  return formatReminderAt(date);
}

/** 规范化提醒：时间非法/超范围返回 undefined；文本折叠空白并截断到 200。 */
export function normalizeReminder(raw: unknown, nowMs: number = Date.now()): Reminder | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const at = sanitizeReminderAt(value.at, nowMs);
  if (!at) return undefined;
  const reminder: Reminder = { at };
  if (typeof value.text === "string") {
    const text = value.text.replace(/\s+/g, " ").trim().slice(0, MAX_REMINDER_TEXT);
    if (text) reminder.text = text;
  }
  if (value.done === true) reminder.done = true;
  return reminder;
}

/** 提醒是否已过期（已完成的提醒不算过期）。 */
export function reminderOverdue(reminder: Reminder, nowMs: number = Date.now()): boolean {
  if (reminder.done) return false;
  const time = Date.parse(reminder.at);
  return Number.isFinite(time) && time < nowMs;
}

/** 提醒展示文案：`⏰ 2026-01-01 09:00 · 文本`（过期追加「已过期」）。 */
export function reminderLabel(reminder: Reminder, nowMs: number = Date.now()): string {
  const time = Date.parse(reminder.at);
  const clock = (Number.isFinite(time) ? formatReminderAt(new Date(time)) : reminder.at).replace("T", " ");
  const parts = [`⏰ ${clock}`];
  if (reminder.text) parts.push(reminder.text);
  if (reminder.done) parts.push("已完成");
  const label = parts.join(" · ");
  return reminderOverdue(reminder, nowMs) ? `${label}（已过期）` : label;
}

/** 提醒是否可用（时间合法即视为可用；用于插入前的本地校验）。 */
export function isValidReminder(reminder: Reminder, nowMs: number = Date.now()): boolean {
  return Boolean(sanitizeReminderAt(reminder.at, nowMs));
}

/**
 * 用提醒替换一段文本区间（输入 `@` + 查询词后选择「提醒」时使用）。
 * 时间非法时原样返回（调用方先做校验）。
 */
export function insertReminderInSpans(
  spans: InlineSpan[],
  start: number,
  end: number,
  reminder: Reminder,
  nowMs: number = Date.now(),
): InlineSpan[] {
  const at = sanitizeReminderAt(reminder.at, nowMs);
  if (!at) return trimSpans(spans);
  const next: Reminder = { at };
  if (reminder.text) next.text = reminder.text.trim().slice(0, MAX_REMINDER_TEXT);
  if (reminder.done) next.done = true;
  const [left] = splitSpans(spans, Math.max(0, start));
  const [, right] = splitSpans(spans, Math.max(start, end));
  return trimSpans([...left, { text: "", reminder: next }, ...right]);
}

/** 把某个提醒替换为新值（按 at + text 匹配第一个）；next 为空时删除该提醒。 */
export function updateReminderInSpans(
  spans: InlineSpan[],
  previous: Pick<Reminder, "at" | "text">,
  next: Reminder | undefined,
): InlineSpan[] {
  const result: InlineSpan[] = [];
  let replaced = false;
  for (const span of spans) {
    if (!replaced && span.reminder && span.reminder.at === previous.at && (span.reminder.text ?? "") === (previous.text ?? "")) {
      replaced = true;
      if (next) result.push({ text: "", reminder: { ...next } });
      continue;
    }
    result.push({ ...span });
  }
  return trimSpans(result);
}

/** 切换提醒完成状态（点击胶囊时使用；按 at + text 匹配第一个）。 */
export function toggleReminderDoneInSpans(spans: InlineSpan[], at: string, text?: string): InlineSpan[] {
  return spans.map((span) => {
    if (span.reminder && span.reminder.at === at && (span.reminder.text ?? "") === (text ?? "")) {
      return { text: "", reminder: { ...span.reminder, ...(span.reminder.done ? { done: false } : { done: true }) } };
    }
    return { ...span };
  });
}

/** 删除提醒（按 at + text 匹配第一个）。 */
export function removeReminderInSpans(spans: InlineSpan[], at: string, text?: string): InlineSpan[] {
  return updateReminderInSpans(spans, { at, text }, undefined);
}

/** 用纯文本替换 [start,end) 区间（AI「替换选中内容」使用；不保留原行内样式）。 */
export function replaceRangeWithTextInSpans(spans: InlineSpan[], start: number, end: number, text: string): InlineSpan[] {
  const [left] = splitSpans(spans, Math.max(0, start));
  const [, right] = splitSpans(spans, Math.max(start, end));
  const inserted: InlineSpan[] = text ? [{ text }] : [];
  return trimSpans([...left, ...inserted, ...right]);
}

/** 表格行列 / 列宽 / 样式上限（与服务端 model.ts 一致）。 */
export const TABLE_MAX_ROWS = 50;
export const TABLE_MAX_COLS = 20;
export const TABLE_MIN_COL_WIDTH = 24;
export const TABLE_MAX_COL_WIDTH = 800;
export const TABLE_DEFAULT_COL_WIDTH = 120;

/** 分栏预设比例（Batch 1：等宽 / 1:2 / 2:1 / 1:1:2）。 */
export const COLUMN_RATIO_PRESETS: Array<{ label: string; ratios: number[] }> = [
  { label: "等宽", ratios: [1, 1] },
  { label: "1:2", ratios: [1, 2] },
  { label: "2:1", ratios: [2, 1] },
  { label: "1:1:2", ratios: [1, 1, 2] },
];

export function newId(prefix = "blk"): string {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 16)
      : Math.random().toString(16).slice(2, 18);
  return `${prefix}_${random}`;
}

export function emptyContent(): DocContent {
  return { schema: 1, blocks: [] };
}

// --------------------------------------- 多段落引用容器（quote_container，Batch 16）

/**
 * 多段落引用容器（前端，与服务端 `server/apps/docs/model.ts` 同一套规则）：
 * - `children` 1–20 个，只允许段落 / 无序列表 / 有序列表 / 待办 / 代码块，不允许嵌套容器；
 * - `style` default / note / warning / tip（缺省 default，不写回）；
 * - `expanded` 折叠子块（缺省展开）；容器自身没有行内文本，字数 / 大纲只看子块。
 */
export const QUOTE_CONTAINER_STYLES: readonly QuoteContainerStyle[] = ["default", "note", "warning", "tip"];
export const DEFAULT_QUOTE_CONTAINER_STYLE: QuoteContainerStyle = "default";
export const QUOTE_CONTAINER_STYLE_LABELS: Record<QuoteContainerStyle, string> = {
  default: "引用",
  note: "提示",
  warning: "警告",
  tip: "要点",
};
export const QUOTE_CONTAINER_STYLE_HINTS: Record<QuoteContainerStyle, string> = {
  default: "普通引用容器",
  note: "蓝色提示",
  warning: "橙色警告",
  tip: "绿色要点",
};
export const MAX_QUOTE_CONTAINER_CHILDREN = 20;
export const QUOTE_CONTAINER_CHILD_TYPES = ["paragraph", "bulleted_list", "numbered_list", "todo", "code"] as const;
export type QuoteContainerChildType = (typeof QUOTE_CONTAINER_CHILD_TYPES)[number];

/** 是否允许作为引用容器的子块类型（与服务端 isQuoteContainerChildType 一致）。 */
export function isQuoteContainerChildType(type: unknown): type is QuoteContainerChildType {
  return typeof type === "string" && (QUOTE_CONTAINER_CHILD_TYPES as readonly string[]).includes(type);
}

/** 样式规范化：非法值回退 default。 */
export function normalizeQuoteContainerStyle(value: unknown): QuoteContainerStyle {
  return QUOTE_CONTAINER_STYLES.includes(value as QuoteContainerStyle)
    ? (value as QuoteContainerStyle)
    : DEFAULT_QUOTE_CONTAINER_STYLE;
}

/** 读取容器样式（旧块 / 非法值按 default 处理）。 */
export function quoteContainerStyleOf(block: Pick<DocBlock, "style"> | undefined): QuoteContainerStyle {
  return normalizeQuoteContainerStyle(block?.style);
}

/** 容器的中文可读说明（编辑器 / 块菜单）：`提示 · 2 段`。 */
export function quoteContainerLabel(block: Pick<DocBlock, "style" | "children">): string {
  const style = QUOTE_CONTAINER_STYLE_LABELS[quoteContainerStyleOf(block)];
  return `${style} · ${block.children?.length ?? 0} 段`;
}

/** 返回应用样式后的新块（不修改入参；default 时删除字段，保持缺省不写回）。 */
export function withQuoteContainerStyle(block: DocBlock, style: QuoteContainerStyle): DocBlock {
  const next: DocBlock = { ...block };
  if (style === DEFAULT_QUOTE_CONTAINER_STYLE) delete next.style;
  else next.style = style;
  return next;
}

/** 容器子块的纯文本（按子块顺序，用于统计 / 转换 / 复制摘要）。 */
export function quoteContainerPlainText(children: DocBlock[] | undefined): string {
  return (children ?? [])
    .map((child) => (child.type === "code" ? child.text ?? "" : blockPlainText(child)))
    .filter(Boolean)
    .join("\n");
}

/** 找到某个块的引用容器父块（不在容器内返回 undefined）。 */
export function quoteContainerParentOf(blocks: DocBlock[], blockId: string): DocBlock | undefined {
  const parent = findBlockLocation(blocks, blockId)?.parent;
  return parent?.type === "quote_container" ? parent : undefined;
}

export interface BlockTypeDef {
  type: BlockType;
  label: string;
  icon: string;
}

export const BLOCK_TYPE_DEFS: BlockTypeDef[] = [
  { type: "paragraph", label: "正文", icon: "¶" },
  { type: "heading", label: "标题", icon: "H1" },
  { type: "bulleted_list", label: "无序列表", icon: "•" },
  { type: "numbered_list", label: "有序列表", icon: "1." },
  { type: "todo", label: "待办事项", icon: "☑" },
  { type: "quote", label: "引用", icon: "❝" },
  { type: "quote_container", label: "引用容器", icon: "❞" },
  { type: "callout", label: "高亮块", icon: "💡" },
  { type: "code", label: "代码块", icon: "</>" },
  { type: "equation", label: "公式", icon: "Σ" },
  { type: "divider", label: "分割线", icon: "—" },
  { type: "image", label: "图片", icon: "🖼" },
  { type: "file", label: "附件", icon: "📎" },
  { type: "embed", label: "视频 / 网页", icon: "🎬" },
  { type: "table", label: "表格", icon: "▦" },
  { type: "toggle", label: "折叠块", icon: "▸" },
  { type: "bookmark", label: "书签", icon: "🔖" },
  { type: "table_of_contents", label: "目录", icon: "≡" },
  { type: "columns", label: "分栏", icon: "▥" },
  { type: "subpage_list", label: "子页面列表", icon: "🗂" },
];

export const BLOCK_TYPE_LABEL: Record<BlockType, string> = Object.fromEntries(
  BLOCK_TYPE_DEFS.map((item) => [item.type, item.label]),
) as Record<BlockType, string>;

export function createBlock(type: BlockType, patch: Partial<DocBlock> = {}): DocBlock {
  const block: DocBlock = { id: newId(), type };
  switch (type) {
    case "heading":
      block.level = clampHeadingLevel(patch.level);
      block.spans = patch.spans ?? [{ text: "" }];
      break;
    case "todo":
      block.checked = patch.checked ?? false;
      block.spans = patch.spans ?? [{ text: "" }];
      break;
    case "code":
      block.text = patch.text ?? "";
      block.language = patch.language ?? "text";
      break;
    case "equation":
      block.latex = clampLatex(patch.latex) ?? DEFAULT_EQUATION_LATEX;
      break;
    case "callout":
      block.emoji = patch.emoji ?? "💡";
      block.tone = patch.tone ?? "blue";
      block.spans = patch.spans ?? [{ text: "" }];
      break;
    case "image":
      block.src = patch.src ?? "";
      block.alt = patch.alt ?? "";
      if (patch.width !== undefined) {
        const width = clampImageWidth(patch.width);
        if (width) block.width = width;
      }
      if (patch.caption?.trim()) block.caption = patch.caption.trim().slice(0, MAX_IMAGE_CAPTION);
      if (patch.align === "left" || patch.align === "center" || patch.align === "right") block.align = patch.align;
      const crop = normalizeImageCrop(patch.crop);
      if (crop) block.crop = crop;
      if (patch.mask === "rect" || patch.mask === "rounded" || patch.mask === "circle") block.mask = patch.mask;
      break;
    case "file":
      block.url = patch.url ?? "";
      block.name = patch.name ?? "附件";
      block.mime = patch.mime ?? "";
      block.size = patch.size ?? 0;
      break;
    case "embed":
      block.url = patch.url ?? "";
      block.title = patch.title ?? "";
      block.kind = patch.kind ?? "web";
      break;
    case "table":
      block.header = patch.header ?? true;
      block.headerColumn = patch.headerColumn ?? false;
      block.rows = patch.rows ?? [
        ["列 1", "列 2"],
        ["", ""],
      ];
      if (patch.colWidths?.length) block.colWidths = [...patch.colWidths];
      if (patch.cellStyles && Object.keys(patch.cellStyles).length) {
        block.cellStyles = Object.fromEntries(Object.entries(patch.cellStyles).map(([key, style]) => [key, { ...style }]));
      }
      if (patch.merges?.length) block.merges = [...patch.merges];
      break;
    case "toggle":
      block.expanded = patch.expanded ?? true;
      block.spans = patch.spans ?? [{ text: "折叠内容" }];
      block.children = patch.children ?? [createBlock("paragraph", { spans: [{ text: "" }] })];
      break;
    case "bookmark":
      block.url = patch.url ?? "https://";
      block.title = patch.title ?? "";
      block.description = patch.description ?? "";
      break;
    case "table_of_contents":
      // 目录块没有自有内容（渲染时从 heading 实时生成），不需要初始化字段。
      break;
    case "subpage_list":
      // 子页面列表块（Batch 3）同样没有自有内容（渲染时按 parentId 实时生成）。
      break;
    case "columns": {
      // 默认 2 栏，每栏一个空段落；可传 columns 指定栏内容/栏数（2–5）。
      const requested = patch.columns?.length ?? MIN_COLUMNS;
      const count = Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, requested));
      block.columns = Array.from({ length: count }, () => [createBlock("paragraph")]);
      if (patch.columns?.length) {
        block.columns = patch.columns.map((column) => column.map((child) => cloneBlockDeep(child)));
      }
      const ratios = normalizeColumnRatios(patch.widthRatios, block.columns.length);
      if (ratios) block.widthRatios = ratios;
      break;
    }
    case "quote_container": {
      // Batch 16：默认一个空段落子块（空容器会被服务端规范化丢弃）；折叠状态可选。
      const style = normalizeQuoteContainerStyle(patch.style);
      if (style !== DEFAULT_QUOTE_CONTAINER_STYLE) block.style = style;
      if (patch.expanded === false) block.expanded = false;
      block.children = patch.children?.length
        ? patch.children.slice(0, MAX_QUOTE_CONTAINER_CHILDREN).map((child) => cloneBlockDeep(child))
        : [createBlock("paragraph")];
      break;
    }
    case "divider":
      break;
    default:
      block.spans = patch.spans ?? [{ text: "" }];
      break;
  }
  if (patch.align) block.align = patch.align;
  if (patch.indent) block.indent = patch.indent;
  return block;
}

/** 把块转换成另一种类型，尽量保留文本与缩进。 */
export function convertBlock(block: DocBlock, type: BlockType): DocBlock {
  if (block.type === type) return block;
  const text =
    textOfSpans(block.spans) ||
    block.text ||
    block.latex ||
    (block.type === "columns" ? columnsPlainText(block.columns) : "") ||
    (block.type === "quote_container" ? quoteContainerPlainText(block.children) : "");
  const next = createBlock(type, {
    spans: [{ text }],
    indent: block.indent,
    align: block.align,
    ...(block.type === "heading" && type === "heading" ? { level: block.level } : {}),
  });
  next.id = block.id;
  if (type === "code") {
    next.text = text;
    next.language = block.language ?? "text";
  }
  if (type === "equation") {
    next.latex = clampLatex(block.latex) ?? clampLatex(text) ?? DEFAULT_EQUATION_LATEX;
    next.spans = undefined;
  }
  if (type === "heading") next.level = clampHeadingLevel(block.level);
  if (type === "subpage_list") next.spans = undefined;
  if (type === "todo") next.checked = block.checked ?? false;
  if (type === "callout") {
    next.emoji = block.emoji ?? "💡";
    next.tone = block.tone ?? "blue";
  }
  if (type === "toggle") {
    next.expanded = block.expanded ?? true;
    next.children = block.children ?? [createBlock("paragraph")];
  }
  if (type === "image" && block.type === "image") next.src = block.src;
  if (type === "columns") {
    // 转换成分栏：原文本放进第一栏，其余栏留空段落；同类型保留原栏内容。
    if (block.type === "columns" && block.columns?.length) {
      next.columns = block.columns.map((column) => column.map((child) => cloneBlockDeep(child)));
    } else {
      next.columns = [[createBlock("paragraph", { spans: text ? [{ text }] : [{ text: "" }] })], [createBlock("paragraph")]];
    }
    next.spans = undefined;
    while (next.columns.length < MIN_COLUMNS) next.columns.push([createBlock("paragraph")]);
    next.columns = next.columns.slice(0, MAX_COLUMNS);
  }
  if (type === "quote_container") {
    // Batch 16：其它块转容器 → 原文本放进第一个子段落；容器转容器时保留子块 / 样式。
    next.spans = undefined;
    next.children =
      block.type === "quote_container"
        ? (block.children ?? []).map((child) => cloneBlockDeep(child))
        : [createBlock("paragraph", { spans: text ? [{ text }] : [{ text: "" }] })];
    if (block.type === "quote_container") {
      if (block.style) next.style = block.style;
      if (block.expanded === false) next.expanded = false;
    }
  }
  return next;
}

export function isInlineBlock(block: DocBlock): boolean {
  return (
    block.type === "paragraph" ||
    block.type === "heading" ||
    block.type === "bulleted_list" ||
    block.type === "numbered_list" ||
    block.type === "todo" ||
    block.type === "quote" ||
    block.type === "callout" ||
    block.type === "toggle"
  );
}

export function isListBlock(block: DocBlock): boolean {
  return block.type === "bulleted_list" || block.type === "numbered_list" || block.type === "todo";
}

// -------------------------------------- 子页面列表块显示设置（Batch 9）
//
// subpage_list 块的 showDepth / hideEmpty 只影响渲染：showDepth=2 时在直接子页面
// 之下再列出一层孙页面；hideEmpty=true 时没有子页面就整块不渲染。旧文档没有这两个
// 字段时按「只显示直接子页面 + 显示空态」处理，与服务端 model.ts 一致。

export const SUBPAGE_DEPTHS = [1, 2] as const;
export type SubpageShowDepth = (typeof SUBPAGE_DEPTHS)[number];
export const SUBPAGE_DEPTH_LABELS: Record<SubpageShowDepth, string> = {
  1: "仅直接子页面",
  2: "含子页面层级（2 层）",
};

/** 显示层级规范化：只接受 2，其它值回退 1（与服务端 normalizeSubpageShowDepth 一致）。 */
export function normalizeSubpageShowDepth(value: unknown): SubpageShowDepth {
  return value === 2 ? 2 : 1;
}

/** 读取子页面列表块的显示层级（旧块缺省 1）。 */
export function subpageShowDepthOf(block: Pick<DocBlock, "showDepth"> | undefined): SubpageShowDepth {
  return normalizeSubpageShowDepth(block?.showDepth);
}

/** 读取子页面列表块的「空态隐藏」设置（缺省 false）。 */
export function subpageHideEmptyOf(block: Pick<DocBlock, "hideEmpty"> | undefined): boolean {
  return block?.hideEmpty === true;
}

/** 返回应用设置后的新块（不修改入参；重置回缺省时删除字段）。 */
export function withSubpageSettings(
  block: DocBlock,
  patch: { showDepth?: SubpageShowDepth; hideEmpty?: boolean },
): DocBlock {
  const next: DocBlock = { ...block };
  if (patch.showDepth !== undefined) {
    if (patch.showDepth === 2) next.showDepth = 2;
    else delete next.showDepth;
  }
  if (patch.hideEmpty !== undefined) {
    if (patch.hideEmpty) next.hideEmpty = true;
    else delete next.hideEmpty;
  }
  return next;
}

// ----------------------------------------------------------------- span utils

export function textOfSpans(spans: InlineSpan[] | undefined): string {
  // 公式按 LaTeX 源码计入（字数 / 纯文本包含公式）；提及不计入正文纯文本。
  return (spans ?? []).map((span) => span.equation ?? span.text).join("");
}

export function cloneSpans(spans: InlineSpan[] | undefined): InlineSpan[] {
  return (spans ?? []).map((span) => ({ ...span }));
}

export function trimSpans(spans: InlineSpan[]): InlineSpan[] {
  const result: InlineSpan[] = [];
  for (const span of spans) {
    // 公式 / 提及 / 脚注 / 提醒 span 的 text 为空串，但它们是有内容的行内元素，不能丢。
    if (!span.text && !span.equation && !span.mention && !span.footnote && !span.reminder) continue;
    result.push({
      ...span,
      ...(span.mention ? { mention: { ...span.mention } } : {}),
      ...(span.footnote ? { footnote: { ...span.footnote } } : {}),
      ...(span.reminder ? { reminder: { ...span.reminder } } : {}),
    });
  }
  return result;
}

export function normalizeSpansLocal(spans: InlineSpan[]): InlineSpan[] {
  return trimSpans(spans);
}

/** 在指定字符偏移处把 spans 切成两半。 */
export function splitSpans(spans: InlineSpan[], offset: number): [InlineSpan[], InlineSpan[]] {
  const left: InlineSpan[] = [];
  const right: InlineSpan[] = [];
  let cursor = 0;
  for (const span of spans) {
    const start = cursor;
    const end = cursor + span.text.length;
    cursor = end;
    if (end <= offset) {
      left.push({ ...span });
      continue;
    }
    if (start >= offset) {
      right.push({ ...span });
      continue;
    }
    const cut = offset - start;
    if (cut > 0) left.push({ ...span, text: span.text.slice(0, cut) });
    if (cut < span.text.length) right.push({ ...span, text: span.text.slice(cut) });
  }
  return [trimSpans(left), trimSpans(right)];
}

/** 在字符偏移处插入纯文本（保留两侧行内样式）。 */
export function insertTextInSpans(spans: InlineSpan[], offset: number, text: string): InlineSpan[] {
  const [left, right] = splitSpans(spans, offset);
  if (!text) return trimSpans([...left, ...right]);
  // 新插入的文字继承左侧 span 的样式（如果没有左侧则继承右侧），体验更自然。
  const styleSource = left[left.length - 1] ?? right[0];
  const inherited: InlineSpan = styleSource
    ? {
        text,
        ...(styleSource.bold ? { bold: true } : {}),
        ...(styleSource.italic ? { italic: true } : {}),
        ...(styleSource.underline ? { underline: true } : {}),
        ...(styleSource.strike ? { strike: true } : {}),
        ...(styleSource.code ? { code: true } : {}),
        ...(styleSource.highlight ? { highlight: true } : {}),
        ...(styleSource.color ? { color: styleSource.color } : {}),
        ...(styleSource.bg ? { bg: styleSource.bg } : {}),
        ...(styleSource.fontSize ? { fontSize: styleSource.fontSize } : {}),
        ...(styleSource.link ? { link: styleSource.link } : {}),
      }
    : { text };
  return trimSpans([...left, inherited, ...right]);
}

/** 删除字符区间（Backspace/Delete 合并时用）。 */
export function deleteRangeInSpans(spans: InlineSpan[], start: number, end: number): InlineSpan[] {
  const [left] = splitSpans(spans, start);
  const [, right] = splitSpans(spans, end);
  return trimSpans([...left, ...right]);
}

/**
 * 在字符偏移处插入一个行内公式 span（公式本身占 0 个文本字符）。
 * 偏移落在 span 中间时插到该 span 之前，保证模型结构稳定。
 */
export function insertEquationInSpans(spans: InlineSpan[], offset: number, latex: string): InlineSpan[] {
  const clean = clampLatex(latex);
  if (!clean) return trimSpans(spans);
  const equation: InlineSpan = { text: "", equation: clean };
  const result: InlineSpan[] = [];
  let cursor = 0;
  let inserted = false;
  for (const span of spans) {
    const length = span.text.length;
    if (!inserted && offset < cursor + length) {
      result.push(equation);
      inserted = true;
    }
    result.push({ ...span });
    cursor += length;
  }
  if (!inserted) result.push(equation);
  return trimSpans(result);
}

/**
 * 把某个行内公式替换为新 LaTeX；`nextLatex` 为空时删除该公式。
 * 找不到匹配（或匹配到非公式 span）时原样返回（只影响第一个匹配）。
 */
export function replaceInlineEquation(spans: InlineSpan[], previousLatex: string, nextLatex: string): InlineSpan[] {
  const next = clampLatex(nextLatex);
  let replaced = false;
  const result: InlineSpan[] = [];
  for (const span of spans) {
    if (!replaced && span.equation === previousLatex) {
      replaced = true;
      if (next) result.push({ text: "", equation: next });
      continue;
    }
    result.push({ ...span });
  }
  return trimSpans(result);
}

/** 把一个行内公式从 spans 中删除（按 LaTeX 内容匹配第一个）。 */
export function removeInlineEquation(spans: InlineSpan[], latex: string): InlineSpan[] {
  return replaceInlineEquation(spans, latex, "");
}

/**
 * 用提及替换一段文本区间（输入 `@` 后插入时使用）：
 * 区间 [start, end) 一般是“@ + 查询词”，被整段替换为 mention span。
 */
export function insertMentionInSpans(
  spans: InlineSpan[],
  start: number,
  end: number,
  mention: Mention,
): InlineSpan[] {
  if (!isValidMention(mention)) return trimSpans(spans);
  const [left] = splitSpans(spans, Math.max(0, start));
  const [, right] = splitSpans(spans, Math.max(start, end));
  return trimSpans([...left, { text: "", mention: { ...mention } }, ...right]);
}

/** 段落纯文本偏移 → 提及插入用：把一张提及插到指定偏移（替代区间）。 */
export function insertMentionAtEnd(spans: InlineSpan[], mention: Mention): InlineSpan[] {
  return trimSpans([...spans.map((span) => ({ ...span })), { text: "", mention: { ...mention } }]);
}

export function spansLength(spans: InlineSpan[] | undefined): number {
  return textOfSpans(spans).length;
}

// ----------------------------------------------------------- spans <-> HTML

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function spanInnerHtml(span: InlineSpan): string {
  return escapeHtml(span.text).replace(/\n/g, "<br>");
}

function wrapMark(html: string, span: InlineSpan): string {
  let result = html;
  if (span.bold) result = `<strong>${result}</strong>`;
  if (span.italic) result = `<em>${result}</em>`;
  if (span.underline) result = `<u>${result}</u>`;
  if (span.strike) result = `<s>${result}</s>`;
  if (span.highlight) result = `<mark>${result}</mark>`;
  if (span.code) result = `<code>${result}</code>`;
  const styles: string[] = [];
  if (span.color) styles.push(`color:${span.color}`);
  if (span.bg) styles.push(`background-color:${span.bg}`);
  if (span.fontSize) styles.push(`font-size:${span.fontSize}px`);
  if (styles.length) result = `<span style="${styles.join(";")}">${result}</span>`;
  if (span.link) result = `<a href="${escapeHtml(span.link)}" data-link="1">${result}</a>`;
  return result;
}

function escapeAttr(value: string): string {
  return escapeHtml(value);
}

/**
 * 模型 spans → contentEditable innerHTML。
 *
 * 公式 / 提及 / 脚注 / 提醒用 `contenteditable="false"` 的行内元素承载
 * （KaTeX DOM 由 `renderEquationHtml` 生成），并通过 `data-*` 属性在
 * `readSpansFromDom` 里还原成模型字段。脚注编号由调用方传入文档级编号表，
 * 保证正文上标与文末脚注区编号一致。
 */
export function spansToHtml(spans: InlineSpan[] | undefined, footnotes?: FootnoteNumbering): string {
  if (!spans?.length) return "";
  return spans
    .map((span) => {
      if (span.equation) {
        return `<span class="doc-inline-equation" contenteditable="false" data-equation="${escapeAttr(span.equation)}" title="点击编辑公式">${renderEquationHtml(span.equation, false)}</span>`;
      }
      if (span.footnote) {
        const number = footnotes?.byId.get(span.footnote.id) ?? 1;
        return `<sup class="doc-footnote-ref" contenteditable="false" data-footnote="1" data-footnote-id="${escapeAttr(span.footnote.id)}" data-footnote-text="${escapeAttr(span.footnote.text)}" title="脚注 ${number}：${escapeAttr(span.footnote.text)}（点击编辑）">[${number}]</sup>`;
      }
      if (span.reminder) {
        const overdue = reminderOverdue(span.reminder);
        const classes = ["doc-reminder"];
        if (overdue) classes.push("overdue");
        if (span.reminder.done) classes.push("done");
        return `<span class="${classes.join(" ")}" contenteditable="false" data-reminder="1" data-reminder-at="${escapeAttr(span.reminder.at)}" data-reminder-text="${escapeAttr(span.reminder.text ?? "")}" data-reminder-done="${span.reminder.done ? "1" : "0"}" title="${span.reminder.done ? "已完成（点击恢复，Shift+点击编辑）" : overdue ? "已过期（点击标记完成，Shift+点击编辑）" : "点击标记完成，Shift+点击编辑"}">${escapeHtml(reminderLabel(span.reminder))}</span>`;
      }
      if (span.mention) {
        const mention = span.mention;
        if (mention.kind === "doc") {
          return `<span class="doc-mention doc-mention-doc" contenteditable="false" data-mention="doc" data-mention-id="${escapeAttr(mention.id)}" data-mention-title="${escapeAttr(mention.title)}" title="打开文档：${escapeAttr(mention.title)}">${escapeHtml(mentionLabel(mention))}</span>`;
        }
        return `<span class="doc-mention doc-mention-user" contenteditable="false" data-mention="user" data-mention-name="${escapeAttr(mention.name)}" title="用户：${escapeAttr(mention.name)}">${escapeHtml(mentionLabel(mention))}</span>`;
      }
      return wrapMark(spanInnerHtml(span), span);
    })
    .join("");
}

interface DomMarks {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  highlight?: boolean;
  color?: string;
  bg?: string;
  fontSize?: number;
  link?: string;
}

function marksOfElement(element: Element, inherited: DomMarks): DomMarks {
  const tag = element.tagName.toLowerCase();
  const marks: DomMarks = { ...inherited };
  if (tag === "strong" || tag === "b") marks.bold = true;
  if (tag === "em" || tag === "i") marks.italic = true;
  if (tag === "u") marks.underline = true;
  if (tag === "s" || tag === "strike" || tag === "del") marks.strike = true;
  if (tag === "code") marks.code = true;
  if (tag === "mark") marks.highlight = true;
  if (tag === "a") {
    const href = element.getAttribute("href");
    if (href) marks.link = href;
  }
  const style = element.getAttribute("style");
  if (style) {
    const color = /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(style)?.[1]?.trim();
    if (color) marks.color = color;
    const bg =
      /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i.exec(style)?.[1]?.trim() ?? undefined;
    if (bg) marks.bg = bg;
    const fsMatch = /(?:^|;)\s*font-size\s*:\s*([0-9.]+)\s*(px|pt)?/i.exec(style);
    if (fsMatch) {
      const rawNum = Number(fsMatch[1]);
      const unit = (fsMatch[2] ?? "px").toLowerCase();
      const px = Math.round(unit === "pt" ? rawNum * (4 / 3) : rawNum);
      if (Number.isFinite(px) && px >= 12 && px <= 32) marks.fontSize = px;
    }
  }
  return marks;
}

/** 读取 contentEditable 的 innerHTML 为 spans；<br> 变成软换行；公式/提及/脚注/提醒还原为字段。 */
export function readSpansFromDom(root: HTMLElement): InlineSpan[] {
  const spans: InlineSpan[] = [];
  const append = (
    text: string,
    marks: DomMarks,
    special?: { equation?: string; mention?: Mention; footnote?: Footnote; reminder?: Reminder },
  ) => {
    if (!text && !special?.equation && !special?.mention && !special?.footnote && !special?.reminder) return;
    const span: InlineSpan = { text };
    if (special?.equation) {
      span.equation = special.equation;
      spans.push(span);
      return;
    }
    if (special?.footnote) {
      span.footnote = { ...special.footnote };
      spans.push(span);
      return;
    }
    if (special?.reminder) {
      span.reminder = { ...special.reminder };
      spans.push(span);
      return;
    }
    if (special?.mention) {
      span.mention = special.mention;
      spans.push(span);
      return;
    }
    if (marks.bold) span.bold = true;
    if (marks.italic) span.italic = true;
    if (marks.underline) span.underline = true;
    if (marks.strike) span.strike = true;
    if (marks.code) span.code = true;
    if (marks.highlight) span.highlight = true;
    if (marks.color) span.color = marks.color;
    if (marks.bg) span.bg = marks.bg;
    if (marks.fontSize) span.fontSize = marks.fontSize;
    if (marks.link) span.link = marks.link;
    const previous = spans[spans.length - 1];
    if (
      previous &&
      !previous.equation &&
      !previous.mention &&
      previous.bold === span.bold &&
      previous.italic === span.italic &&
      previous.underline === span.underline &&
      previous.strike === span.strike &&
      previous.code === span.code &&
      previous.highlight === span.highlight &&
      previous.color === span.color &&
      previous.bg === span.bg &&
      previous.fontSize === span.fontSize &&
      previous.link === span.link
    ) {
      previous.text += span.text;
      return;
    }
    spans.push(span);
  };
  const walk = (node: Node, marks: DomMarks) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.nodeValue ?? "").replace(/\u200b/g, "").replace(/\u00a0/g, " ");
      append(text, marks);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as HTMLElement;
    // 公式 / 提及：整体读回模型字段，不再深入 KaTeX DOM / 胶囊内部文字。
    const equation = element.getAttribute?.("data-equation");
    if (equation) {
      append("", marks, { equation });
      return;
    }
    const mentionKind = element.getAttribute?.("data-mention");
    if (mentionKind === "doc") {
      const id = element.getAttribute("data-mention-id") ?? "";
      const title = element.getAttribute("data-mention-title") ?? "";
      append("", marks, { mention: { kind: "doc", id, title } });
      return;
    }
    if (mentionKind === "user") {
      const name = element.getAttribute("data-mention-name") ?? "";
      append("", marks, { mention: { kind: "user", name } });
      return;
    }
    // 脚注 / 提醒（Batch 5）：整体读回模型字段，不把上标数字 / 胶囊文案当成正文。
    if (element.getAttribute?.("data-footnote") !== null) {
      const id = element.getAttribute("data-footnote-id") ?? "";
      const text = element.getAttribute("data-footnote-text") ?? "";
      append("", marks, { footnote: { id, text } });
      return;
    }
    if (element.getAttribute?.("data-reminder") !== null) {
      const at = element.getAttribute("data-reminder-at") ?? "";
      const text = element.getAttribute("data-reminder-text") ?? "";
      const done = element.getAttribute("data-reminder-done") === "1";
      append("", marks, { reminder: { at, ...(text ? { text } : {}), ...(done ? { done: true } : {}) } });
      return;
    }
    if (element.tagName === "BR") {
      append("\n", marks);
      return;
    }
    if (element.tagName === "DIV" || element.tagName === "P") {
      // contentEditable 在部分浏览器里用 div 表示换行
      if (element !== root && element.previousSibling) append("\n", marks);
    }
    const nextMarks = marksOfElement(element, marks);
    for (const child of Array.from(element.childNodes)) walk(child, nextMarks);
  };
  for (const child of Array.from(root.childNodes)) walk(child, {});
  return trimSpans(spans);
}

// -------------------------------------------------------------- block tree ops

export interface BlockLocation {
  block: DocBlock;
  siblings: DocBlock[];
  index: number;
  parent: DocBlock | undefined;
  depth: number;
}

export function findBlockLocation(blocks: DocBlock[], id: string, parent?: DocBlock, depth = 0): BlockLocation | undefined {
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.id === id) return { block, siblings: blocks, index, parent, depth };
    if (block.children?.length) {
      const nested = findBlockLocation(block.children, id, block, depth + 1);
      if (nested) return nested;
    }
    if (block.columns?.length) {
      for (const column of block.columns) {
        const nested = findBlockLocation(column, id, block, depth + 1);
        if (nested) return nested;
      }
    }
  }
  return undefined;
}

export function cloneBlockDeep(block: DocBlock): DocBlock {
  const copy: DocBlock = { ...block, id: newId() };
  if (block.spans) {
    copy.spans = block.spans.map((span) => ({
      ...span,
      ...(span.mention ? { mention: { ...span.mention } } : {}),
    }));
  }
  if (block.rows) copy.rows = block.rows.map((row) => [...row]);
  if (block.colWidths) copy.colWidths = [...block.colWidths];
  if (block.widthRatios) copy.widthRatios = [...block.widthRatios];
  if (block.cellStyles) {
    copy.cellStyles = Object.fromEntries(Object.entries(block.cellStyles).map(([key, style]) => [key, { ...style }]));
  }
  if (block.merges) copy.merges = [...block.merges];
  // Batch 10：目录块的显隐配置是数组，复制块 / 内部剪贴板必须深拷贝。
  if (block.levels) copy.levels = [...block.levels];
  if (block.hiddenHeadings) copy.hiddenHeadings = [...block.hiddenHeadings];
  if (block.crop) copy.crop = { ...block.crop };
  if (block.children) copy.children = block.children.map(cloneBlockDeep);
  if (block.columns) copy.columns = block.columns.map((column) => column.map(cloneBlockDeep));
  return copy;
}

export function replaceBlock(blocks: DocBlock[], blockId: string, next: DocBlock): boolean {
  const location = findBlockLocation(blocks, blockId);
  if (!location) return false;
  next.id = blockId;
  location.siblings[location.index] = next;
  return true;
}

export function removeBlockFromTree(blocks: DocBlock[], blockId: string): boolean {
  const location = findBlockLocation(blocks, blockId);
  if (!location) return false;
  location.siblings.splice(location.index, 1);
  return true;
}

export function insertBlockAfter(blocks: DocBlock[], afterId: string | undefined, block: DocBlock): boolean {
  if (!afterId) {
    blocks.push(block);
    return true;
  }
  const location = findBlockLocation(blocks, afterId);
  if (!location) {
    blocks.push(block);
    return true;
  }
  location.siblings.splice(location.index + 1, 0, block);
  return true;
}

/**
 * 预检查：把块拖到目标位置是否允许（Batch 16 起包含引用容器子块类型 / 数量约束）。
 * 与 `moveBlockInTree` 使用同一套规则，编辑器在真正修改模型前先调用它以便给出中文提示。
 */
export function canMoveBlockInTree(
  blocks: DocBlock[],
  blockId: string,
  targetId: string,
  position: "before" | "after",
): boolean {
  if (blockId === targetId) return false;
  const from = findBlockLocation(blocks, blockId);
  const target = findBlockLocation(blocks, targetId);
  if (!from || !target) return false;
  if (findBlockLocation([from.block], targetId)) return false;
  const container = target.parent;
  if (container?.type === "quote_container") {
    if (!isQuoteContainerChildType(from.block.type)) return false;
    if (from.parent?.id !== container.id && (container.children?.length ?? 0) >= MAX_QUOTE_CONTAINER_CHILDREN) {
      return false;
    }
  }
  return true;
}

export function moveBlockInTree(
  blocks: DocBlock[],
  blockId: string,
  targetId: string,
  position: "before" | "after",
): boolean {
  // Batch 16：目标在引用容器内时校验子块类型 / 数量（不能把标题等结构块拖进容器）。
  if (!canMoveBlockInTree(blocks, blockId, targetId, position)) return false;
  const from = findBlockLocation(blocks, blockId);
  const target = findBlockLocation(blocks, targetId);
  if (!from || !target) return false;
  const moved = from.block;
  from.siblings.splice(from.index, 1);
  const freshTarget = findBlockLocation(blocks, targetId);
  if (!freshTarget) return false;
  const insertAt = position === "before" ? freshTarget.index : freshTarget.index + 1;
  freshTarget.siblings.splice(insertAt, 0, moved);
  return true;
}

export function flattenBlocks(blocks: DocBlock[]): DocBlock[] {
  const result: DocBlock[] = [];
  const walk = (list: DocBlock[]) => {
    for (const block of list) {
      result.push(block);
      if (block.children?.length) walk(block.children);
      if (block.columns?.length) {
        for (const column of block.columns) walk(column);
      }
    }
  };
  walk(blocks);
  return result;
}

/** 找上一个/下一个可聚焦的行内块（用于上下方向键）。 */
export function adjacentBlock(blocks: DocBlock[], blockId: string, direction: -1 | 1): DocBlock | undefined {
  const flat = flattenBlocks(blocks).filter((block) => isInlineBlock(block) || block.type === "code" || block.type === "table");
  const index = flat.findIndex((block) => block.id === blockId);
  if (index < 0) return undefined;
  return flat[index + direction];
}

// --------------------------------------------------------------- text & stats

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;
const WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

export function countWords(text: string): number {
  if (!text) return 0;
  return (text.match(CJK_RE)?.length ?? 0) + (text.match(WORD_RE)?.length ?? 0);
}

export function blockPlainText(block: DocBlock): string {
  if (block.type === "code") return block.text ?? "";
  if (block.type === "equation") return block.latex ?? "";
  if (block.type === "image") return `${block.alt ?? ""} ${block.caption ?? ""}`.trim();
  if (block.type === "file") return block.name ?? "";
  if (block.type === "embed") return block.title || block.url || "";
  if (block.type === "bookmark") return `${block.title ?? ""} ${block.url ?? ""}`.trim();
  if (block.type === "table") return (block.rows ?? []).map((row) => row.join(" ")).join("\n");
  // 目录由 heading 派生，不计入正文字数/纯文本，避免重复统计。
  if (block.type === "table_of_contents") return "";
  // 子页面列表由页面树派生，同样不计入正文统计。
  if (block.type === "subpage_list") return "";
  if (block.type === "columns") return columnsPlainText(block.columns);
  return textOfSpans(block.spans);
}

/** 分栏块所有栏的纯文本（按栏顺序，栏之间换行）。 */
export function columnsPlainText(columns: DocBlock[][] | undefined): string {
  return (columns ?? [])
    .map((column) => column.map((child) => blockPlainText(child)).filter(Boolean).join("\n"))
    .filter(Boolean)
    .join("\n");
}

/** 按阅读顺序收集整篇文档的纯文本（含折叠块子块与分栏内块）。 */
export function contentPlainText(content: DocContent): string {
  const lines: string[] = [];
  const visit = (blocks: DocBlock[]) => {
    for (const block of blocks) {
      // 分栏/折叠块的纯文本由子块递归收集，避免与 blockPlainText 重复统计。
      if (block.type !== "columns") {
        const text = blockPlainText(block);
        if (text) lines.push(text);
      }
      if (block.children?.length) visit(block.children);
      if (block.columns?.length) {
        for (const column of block.columns) visit(column);
      }
    }
  };
  visit(content.blocks);
  return lines.join("\n");
}

export interface ContentStats {
  words: number;
  chars: number;
  blocks: number;
}

export function contentStats(content: DocContent): ContentStats {
  const text = contentPlainText(content);
  return {
    words: countWords(text),
    chars: text.replace(/\s/g, "").length,
    blocks: flattenBlocks(content.blocks).length,
  };
}

export function firstLine(block: DocBlock): string {
  return blockPlainText(block).replace(/\s+/g, " ").trim();
}

// -------------------------------------------------------------- table merges

export interface CellPos {
  row: number;
  col: number;
}

export interface TableMergeRect {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

const MERGE_RANGE_RE = /^([A-Za-z]{1,2})([1-9]\d{0,2}):([A-Za-z]{1,2})([1-9]\d{0,2})$/;

/** 列标签 → 1 基列号（A=1、Z=26、AA=27）；非法返回 0。 */
export function columnLabelToIndex(label: string): number {
  const upper = label.trim().toUpperCase();
  if (!/^[A-Z]{1,2}$/.test(upper)) return 0;
  let index = 0;
  for (const char of upper) index = index * 26 + (char.charCodeAt(0) - 64);
  return index;
}

/** 1 基列号 → 列标签（1=A、27=AA）。 */
export function columnIndexToLabel(index: number): string {
  if (!Number.isInteger(index) || index < 1 || index > 702) return "";
  let label = "";
  let cursor = index;
  while (cursor > 0) {
    const remainder = (cursor - 1) % 26;
    label = String.fromCharCode(65 + remainder) + label;
    cursor = Math.floor((cursor - 1) / 26);
  }
  return label;
}

export function parseMergeRange(raw: string | undefined): TableMergeRect | undefined {
  if (!raw) return undefined;
  const match = MERGE_RANGE_RE.exec(raw.trim());
  if (!match) return undefined;
  const startCol = columnLabelToIndex(match[1]);
  const startRow = Number(match[2]);
  const endCol = columnLabelToIndex(match[3]);
  const endRow = Number(match[4]);
  if (!startRow || !startCol || !endRow || !endCol) return undefined;
  if (endRow < startRow || endCol < startCol) return undefined;
  if (endRow === startRow && endCol === startCol) return undefined;
  return { startRow, startCol, endRow, endCol };
}

export function formatMergeRange(rect: TableMergeRect): string {
  return `${columnIndexToLabel(rect.startCol)}${rect.startRow}:${columnIndexToLabel(rect.endCol)}${rect.endRow}`;
}

export interface TableCellGridInfo {
  rowSpan: number;
  colSpan: number;
  covered: boolean;
}

/** 与 service 端一致的合并网格：左上角单元格带跨度，其余被覆盖。 */
export function tableMergeGrid(rows: string[][], merges: string[] | undefined): TableCellGridInfo[][] {
  const rowCount = rows.length;
  const colCount = Math.max(1, ...rows.map((row) => row.length));
  const grid: TableCellGridInfo[][] = Array.from({ length: rowCount }, () =>
    Array.from({ length: colCount }, () => ({ rowSpan: 1, colSpan: 1, covered: false })),
  );
  for (const raw of merges ?? []) {
    const rect = parseMergeRange(raw);
    if (!rect || rect.endRow > rowCount || rect.endCol > colCount) continue;
    const cell = grid[rect.startRow - 1]?.[rect.startCol - 1];
    if (!cell || cell.covered) continue;
    cell.rowSpan = rect.endRow - rect.startRow + 1;
    cell.colSpan = rect.endCol - rect.startCol + 1;
    for (let row = rect.startRow; row <= rect.endRow; row += 1) {
      for (let col = rect.startCol; col <= rect.endCol; col += 1) {
        if (row === rect.startRow && col === rect.startCol) continue;
        const covered = grid[row - 1]?.[col - 1];
        if (covered) covered.covered = true;
      }
    }
  }
  return grid;
}

/** 两次点击的矩形（0 基坐标，自动规范化方向）。 */
export function mergeRectOf(anchor: CellPos, focus: CellPos): TableMergeRect {
  return {
    startRow: Math.min(anchor.row, focus.row) + 1,
    startCol: Math.min(anchor.col, focus.col) + 1,
    endRow: Math.max(anchor.row, focus.row) + 1,
    endCol: Math.max(anchor.col, focus.col) + 1,
  };
}

/** 选区是否覆盖了至少两个单元格（单格不允许合并）。 */
export function canMergeRect(rect: TableMergeRect): boolean {
  return rect.endRow > rect.startRow || rect.endCol > rect.startCol;
}

export function rectIntersects(a: TableMergeRect, b: TableMergeRect): boolean {
  return a.startRow <= b.endRow && a.endRow >= b.startRow && a.startCol <= b.endCol && a.endCol >= b.startCol;
}

export function rectContains(outer: TableMergeRect, inner: TableMergeRect): boolean {
  return (
    outer.startRow <= inner.startRow &&
    outer.endRow >= inner.endRow &&
    outer.startCol <= inner.startCol &&
    outer.endCol >= inner.endCol
  );
}

/** 新增一个合并区域；若与已有合并重叠则返回原列表（编辑器禁用按钮前也会校验）。 */
export function addTableCellMerge(merges: string[] | undefined, rect: TableMergeRect): string[] {
  const current = merges ?? [];
  if (!canMergeRect(rect)) return [...current];
  for (const raw of current) {
    const existing = parseMergeRange(raw);
    if (!existing) continue;
    if (rectIntersects(existing, rect)) return [...current];
  }
  return [...current, formatMergeRange(rect)];
}

/** 拆分：移除与选区相交的全部合并区域（拆分一个合并单元格即移除整块合并）。 */
export function removeTableCellMerges(merges: string[] | undefined, rect: TableMergeRect): string[] {
  return (merges ?? []).filter((raw) => {
    const existing = parseMergeRange(raw);
    if (!existing) return false;
    return !rectIntersects(existing, rect);
  });
}

/** 行列增删后过滤越界/非法合并，保证编辑器与服务端模型一致。 */
export function filterMergesForSize(merges: string[] | undefined, rowCount: number, colCount: number): string[] | undefined {
  const kept = (merges ?? []).filter((raw) => {
    const rect = parseMergeRange(raw);
    return Boolean(rect && rect.endRow <= rowCount && rect.endCol <= colCount);
  });
  return kept.length ? kept : undefined;
}

/** 把线程列表拍平（根评论 + 回复），用于角标/统计。 */
export function flattenComments(comments: DocComment[]): DocComment[] {
  const flat: DocComment[] = [];
  for (const thread of comments) {
    flat.push(thread);
    if (thread.replies?.length) flat.push(...thread.replies);
  }
  return flat;
}

// ------------------------------------------------ 图片区域评论锚点（Batch 6）

/**
 * 图片区域评论（Batch 6）：评论挂到 image 块显示的矩形区域上，rect 四值都是
 * 相对图片显示区域的 0–1 比例。服务端与前端共用同一套规范化规则（越界收敛、
 * w/h ≥ 2%），保证「拖出来的框」与「保存后的区域」一致。
 */

/** 区域最小边长（与服务端 MIN_IMAGE_COMMENT_SIZE 一致）：更小的框视为误触。 */
export const MIN_IMAGE_COMMENT_SIZE = 0.02;
const ANCHOR_PRECISION = 10_000;

/** 图片上的区域评论标记：编号按该图片的线程创建顺序 1..n（解决后仍保留编号）。 */
export interface ImageCommentPin {
  commentId: string;
  number: number;
  rect: ImageCommentRect;
  resolved: boolean;
  author: string;
  body: string;
}

export interface AnchorPoint {
  x: number;
  y: number;
}

/** 图片显示区域的矩形（client 坐标，来自 getBoundingClientRect）。 */
export interface AnchorBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

function anchorUnit(raw: unknown): number | undefined {
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) return undefined;
  return Math.round(Math.max(0, Math.min(1, numeric)) * ANCHOR_PRECISION) / ANCHOR_PRECISION;
}

function anchorRound(value: number): number {
  return Math.round(value * ANCHOR_PRECISION) / ANCHOR_PRECISION;
}

/** 矩形规范化（与服务端 `sanitizeImageCommentRect` 同规则）：x/y 贴边、w/h ≥2%、越界收敛。 */
export function normalizeAnchorRect(raw: unknown): ImageCommentRect | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const rawX = anchorUnit(value.x);
  const rawY = anchorUnit(value.y);
  const rawW = anchorUnit(value.w);
  const rawH = anchorUnit(value.h);
  if (rawX === undefined || rawY === undefined || rawW === undefined || rawH === undefined) return undefined;
  const x = Math.min(rawX, 1 - MIN_IMAGE_COMMENT_SIZE);
  const y = Math.min(rawY, 1 - MIN_IMAGE_COMMENT_SIZE);
  const w = Math.min(Math.max(rawW, MIN_IMAGE_COMMENT_SIZE), 1 - x);
  const h = Math.min(Math.max(rawH, MIN_IMAGE_COMMENT_SIZE), 1 - y);
  return { x: anchorRound(x), y: anchorRound(y), w: anchorRound(w), h: anchorRound(h) };
}

/**
 * 像素框选 → 0–1 相对区域（坐标相对图片显示区域左上角）。
 *
 * 拖动距离小于最小边长（2%）时返回 undefined（视为点击误触，不弹评论框）；
 * 画布尺寸为 0（图片还没加载出来）同样返回 undefined。
 */
export function anchorRectFromPixels(
  start: AnchorPoint,
  end: AnchorPoint,
  width: number,
  height: number,
): ImageCommentRect | undefined {
  if (!(width > 0) || !(height > 0)) return undefined;
  const left = Math.min(start.x, end.x);
  const top = Math.min(start.y, end.y);
  const right = Math.max(start.x, end.x);
  const bottom = Math.max(start.y, end.y);
  const w = (right - left) / width;
  const h = (bottom - top) / height;
  if (w < MIN_IMAGE_COMMENT_SIZE || h < MIN_IMAGE_COMMENT_SIZE) return undefined;
  return normalizeAnchorRect({ x: left / width, y: top / height, w, h });
}

/** 浏览器 client 坐标（pointer 事件）→ 相对图片显示区域：内部换算成区域坐标后同上。 */
export function anchorRectFromClient(
  start: AnchorPoint,
  end: AnchorPoint,
  bounds: AnchorBounds | null | undefined,
): ImageCommentRect | undefined {
  if (!bounds) return undefined;
  return anchorRectFromPixels(
    { x: start.x - bounds.left, y: start.y - bounds.top },
    { x: end.x - bounds.left, y: end.y - bounds.top },
    bounds.width,
    bounds.height,
  );
}

function anchorPercent(value: number): string {
  return `${Math.round(value * 10_000) / 100}%`;
}

/** 0–1 矩形 → 绝对定位样式（百分比）：框选预览 / 已保存区域 / 闪烁高亮共用。 */
export function anchorRectToStyle(rect: ImageCommentRect): {
  left: string;
  top: string;
  width: string;
  height: string;
} {
  return {
    left: anchorPercent(rect.x),
    top: anchorPercent(rect.y),
    width: anchorPercent(rect.w),
    height: anchorPercent(rect.h),
  };
}

/** 编号标记的位置样式：矩形中心（区域很小时也不会跑到图片外）。 */
export function anchorRectCenterStyle(rect: ImageCommentRect): { left: string; top: string } {
  return {
    left: anchorPercent(rect.x + rect.w / 2),
    top: anchorPercent(rect.y + rect.h / 2),
  };
}

/** 区域的可读描述（与服务端 `imageCommentAnchorLabel` 一致）：`区域 12%,20% · 30%×15%`。 */
export function anchorRectLabel(rect: ImageCommentRect | undefined): string {
  if (!rect) return "";
  const percent = (value: number) => Math.round(value * 100);
  return `区域 ${percent(rect.x)}%,${percent(rect.y)}% · ${percent(rect.w)}%×${percent(rect.h)}%`;
}

/** 编号的展示标签：`图片区域 1`。 */
export function anchorRegionLabel(number: number): string {
  return `图片区域 ${number}`;
}

/**
 * 按图片块分组生成编号标记：只统计**根评论**（回复不单独编号），按传入线程列表
 * 顺序（服务端 created_at 升序）编号 1..n；锚点缺失 / 非法的评论跳过。
 */
export function imageCommentPins(comments: DocComment[]): Map<string, ImageCommentPin[]> {
  const groups = new Map<string, ImageCommentPin[]>();
  for (const thread of comments) {
    if (thread.parentId || !thread.anchor) continue;
    const rect = normalizeAnchorRect(thread.anchor.rect);
    if (!rect) continue;
    const blockId = thread.anchor.blockId;
    const list = groups.get(blockId) ?? [];
    list.push({
      commentId: thread.id,
      number: list.length + 1,
      rect,
      resolved: thread.resolved,
      author: thread.author,
      body: thread.body,
    });
    groups.set(blockId, list);
  }
  return groups;
}

/** 评论 id → 标记（评论面板显示「图片区域 n」/ 定位按钮用）。 */
export function imageCommentPinMap(comments: DocComment[]): Map<string, ImageCommentPin> {
  const map = new Map<string, ImageCommentPin>();
  for (const list of imageCommentPins(comments).values()) {
    for (const pin of list) map.set(pin.commentId, pin);
  }
  return map;
}

// ------------------------------------------------------- columns & table (Batch 1)

/**
 * 分栏宽度比例：按栏数截断/补齐（缺省 1），每项收敛到 1–99 后归一化为总和
 * 100 的整数比例（最大余数法）。与服务端 `normalizeColumnRatios` 完全一致。
 */
export function normalizeColumnRatios(raw: unknown, count: number): number[] | undefined {
  if (!Array.isArray(raw) || !raw.length || count < 1) return undefined;
  const bases = raw.slice(0, count).map((value) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(1, Math.min(99, Math.trunc(number))) : 1;
  });
  while (bases.length < count) bases.push(1);
  const total = bases.reduce((sum, value) => sum + value, 0);
  const ratios = bases.map((value) => Math.max(1, Math.round((value / total) * 100)));
  let sum = ratios.reduce((acc, value) => acc + value, 0);
  let guard = 0;
  while (sum !== 100 && guard < 50) {
    guard += 1;
    if (sum > 100) {
      let index = 0;
      for (let cursor = 1; cursor < ratios.length; cursor += 1) if (ratios[cursor] > ratios[index]) index = cursor;
      if (ratios[index] <= 1) break;
      ratios[index] -= 1;
      sum -= 1;
    } else {
      let index = 0;
      for (let cursor = 1; cursor < ratios.length; cursor += 1) if (ratios[cursor] < ratios[index]) index = cursor;
      ratios[index] += 1;
      sum += 1;
    }
  }
  return ratios;
}

/** 分栏 CSS 网格模板：有比例时 `33fr 67fr`，否则等宽 `1fr 1fr …`。 */
export function columnGridTemplate(columnCount: number, widthRatios?: number[]): string {
  const count = Math.max(1, Math.min(MAX_COLUMNS, Math.trunc(columnCount)));
  const ratios = widthRatios?.length === count ? widthRatios : undefined;
  if (!ratios) return `repeat(${count}, minmax(0, 1fr))`;
  return ratios.map((ratio) => `${Math.max(1, Math.round(ratio))}fr`).join(" ");
}

/** 表格列宽（长度对齐列数；缺省 120px），用于 colgroup 与拖拽初始值。 */
export function tableColWidths(rows: string[][], colWidths?: number[]): number[] {
  const count = Math.max(1, ...rows.map((row) => row.length));
  const widths: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const value = colWidths?.[index];
    widths.push(
      typeof value === "number" && Number.isFinite(value)
        ? Math.max(TABLE_MIN_COL_WIDTH, Math.min(TABLE_MAX_COL_WIDTH, Math.round(value)))
        : TABLE_DEFAULT_COL_WIDTH,
    );
  }
  return widths;
}

/** 单元格样式键（1 基，与服务端 cellStyles 的 "r,c" 一致）。 */
export function tableCellStyleKey(row: number, col: number): string {
  return `${row + 1},${col + 1}`;
}

export function tableCellStyle(block: DocBlock, row: number, col: number): TableCellStyle | undefined {
  return block.cellStyles?.[tableCellStyleKey(row, col)];
}

/**
 * 给矩形选区（0 基、含端点）批量设置单元格样式：`undefined` 字段表示清除该属性。
 * 返回新的 cellStyles（没有有效样式时返回 undefined）。
 */
export function applyTableCellStyles(
  cellStyles: Record<string, TableCellStyle> | undefined,
  selection: { startRow: number; startCol: number; endRow: number; endCol: number },
  patch: Partial<TableCellStyle> & { clear?: boolean },
): Record<string, TableCellStyle> | undefined {
  const next: Record<string, TableCellStyle> = {};
  for (const [key, style] of Object.entries(cellStyles ?? {})) next[key] = { ...style };
  for (let row = selection.startRow; row <= selection.endRow; row += 1) {
    for (let col = selection.startCol; col <= selection.endCol; col += 1) {
      const key = tableCellStyleKey(row, col);
      const current = { ...(next[key] ?? {}) };
      if (patch.clear) {
        delete next[key];
        continue;
      }
      if (patch.bg !== undefined) {
        if (patch.bg) current.bg = patch.bg;
        else delete current.bg;
      }
      if (patch.color !== undefined) {
        if (patch.color) current.color = patch.color;
        else delete current.color;
      }
      if (patch.align !== undefined) {
        if (patch.align) current.align = patch.align;
        else delete current.align;
      }
      if (current.bg || current.color || current.align) next[key] = current;
      else delete next[key];
    }
  }
  return Object.keys(next).length ? next : undefined;
}

/** 文件大小的可读形式（B / KB / MB）。 */
export function formatFileSize(size: number | undefined): string {
  if (!size || !Number.isFinite(size) || size <= 0) return "";
  if (size < 1024) return `${Math.round(size)} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/** 文件扩展名（小写，不含点）；无扩展名返回空串。 */
export function fileExtensionOf(name: string | undefined): string {
  if (!name) return "";
  const base = name.split(/[?#]/)[0];
  const index = base.lastIndexOf(".");
  return index >= 0 ? base.slice(index + 1).toLowerCase() : "";
}

export function isImageFile(block: DocBlock): boolean {
  const mime = (block.mime ?? "").toLowerCase();
  const ext = fileExtensionOf(block.name ?? block.url);
  return mime.startsWith("image/") || ["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext);
}

/** 可以在线内联预览的文本类文件（txt/csv/md/json/log 等）。 */
export function isPreviewableTextFile(block: DocBlock): boolean {
  const mime = (block.mime ?? "").toLowerCase();
  const ext = fileExtensionOf(block.name ?? block.url);
  return (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    ["txt", "csv", "md", "markdown", "json", "log", "csv", "yaml", "yml", "xml"].includes(ext)
  );
}

/** 附件图标（按扩展名）。 */
export function fileIconOf(name: string | undefined): string {
  switch (fileExtensionOf(name)) {
    case "pdf":
      return "📕";
    case "docx":
      return "📘";
    case "xlsx":
      return "📗";
    case "pptx":
      return "📙";
    case "zip":
      return "🗜";
    case "png":
    case "jpg":
    case "jpeg":
    case "gif":
    case "webp":
      return "🖼";
    case "md":
      return "📝";
    case "csv":
      return "📊";
    default:
      return "📄";
  }
}

/** 内嵌块 URL 只允许 http(s)（与后端 sanitizeEmbedUrl 一致，用于决定是否渲染 iframe）。 */
export function safeEmbedUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const url = value.trim();
  return /^https?:\/\/[^\s<>"']+$/i.test(url) ? url : undefined;
}

/** 复制文本到剪贴板：优先 Clipboard API，降级到 execCommand（旧 Electron/非安全上下文）。 */
export async function copyPlainText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to execCommand fallback
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

// -------------------------------------------------------------------- outline

/** 从块树提取大纲（与服务端 extractOutline 同一规则：只取 heading，含折叠块内标题）。 */
export function extractOutline(content: DocContent): DocOutlineEntry[] {
  const outline: DocOutlineEntry[] = [];
  const visit = (blocks: DocBlock[], depth: number) => {
    for (const block of blocks) {
      if (block.type === "heading") {
        outline.push({
          blockId: block.id,
          level: clampHeadingLevel(block.level),
          text: textOfSpans(block.spans).trim(),
          depth,
        });
      }
      if (block.children?.length) visit(block.children, depth + 1);
      if (block.columns?.length) {
        for (const column of block.columns) visit(column, depth + 1);
      }
    }
  };
  visit(content.blocks, 0);
  return outline;
}

// -------------------------------------------------------- heading fold (Batch 15)

/**
 * 标题折叠范围（纯函数，会话级 UI 状态，不写库）：
 * 从 `blocks[index]` 这个标题开始，折叠它下面**所有层级更深**的块，直到遇到
 * 下一个同级或更高级标题（或列表结尾）。只作用于同一个块列表（根列表 / 折叠块
 * 子块 / 分栏栏内块各自独立），不跨容器。
 *
 * 返回 `end`（第一个不被隐藏的下标，exclusive）、`count`（隐藏块数）与
 * `hiddenIds`；`blocks[index]` 不是标题时返回 undefined。
 */
export interface HeadingFoldRange {
  /** 标题块下标。 */
  index: number;
  /** 标题层级（1–6）。 */
  level: number;
  /** 被隐藏范围的结束下标（exclusive）。 */
  end: number;
  /** 隐藏块数量（= end - index - 1；0 表示标题下没有内容，无需折叠）。 */
  count: number;
  /** 被隐藏块的 id（按阅读顺序）。 */
  hiddenIds: string[];
}

export function headingFoldRange(blocks: readonly DocBlock[], index: number): HeadingFoldRange | undefined {
  const block = blocks[index];
  if (!block || block.type !== "heading") return undefined;
  const level = clampHeadingLevel(block.level);
  let end = index + 1;
  while (end < blocks.length) {
    const next = blocks[end]!;
    // 遇到同级或更高级标题：折叠范围结束（该标题本身仍显示）。
    if (next.type === "heading" && clampHeadingLevel(next.level) <= level) break;
    end += 1;
  }
  const hiddenIds = blocks.slice(index + 1, end).map((item) => item.id);
  return { index, level, end, count: end - index - 1, hiddenIds };
}

/** 折叠感知的可见行：被上方折叠标题隐藏的块不出现在 rows 里。 */
export interface FoldVisibleBlock {
  block: DocBlock;
  /** 在原始块列表中的下标（编号列表序号等仍按原顺序计算）。 */
  index: number;
  /** 该块是否是被折叠的标题（用于渲染「N」计数与展开按钮状态）。 */
  folded: boolean;
  /** 折叠标题下方隐藏的块数（非折叠标题 / 普通块为 0）。 */
  foldCount: number;
}

/**
 * 计算一个块列表在给定折叠集合下的可见行（纯函数）：
 *   - 折叠集合按块 id 记录（标题块 id），只隐藏「同一列表内、层级更深」的后续块；
 *   - 折叠的标题本身仍然显示（带计数），其余被隐藏块不在结果里；
 *   - 未折叠标题的 `foldCount` 也会算出来（供按钮显示可折叠块数 / aria-label）。
 *
 * 多选 / 复制 / 移动等操作都在完整内容模型上运行（selection.ts / Editor），
 * 不经过这里，因此折叠隐藏的块仍然参与这些操作。
 */
export function foldVisibleBlocks(
  blocks: readonly DocBlock[],
  foldedIds: ReadonlySet<string>,
): FoldVisibleBlock[] {
  const rows: FoldVisibleBlock[] = [];
  let cursor = 0;
  while (cursor < blocks.length) {
    const block = blocks[cursor]!;
    const range = headingFoldRange(blocks, cursor);
    const folded = block.type === "heading" && foldedIds.has(block.id);
    rows.push({ block, index: cursor, folded, foldCount: range?.count ?? 0 });
    if (folded && range && range.count > 0) {
      cursor = range.end;
      continue;
    }
    cursor += 1;
  }
  return rows;
}

/** 判断某块是否被同列表内上方某个已折叠标题隐藏（纯函数，供测试/定位使用）。 */
export function isBlockHiddenByFold(
  blocks: readonly DocBlock[],
  index: number,
  foldedIds: ReadonlySet<string>,
): boolean {
  for (let cursor = 0; cursor < index; cursor += 1) {
    const block = blocks[cursor]!;
    if (block.type !== "heading" || !foldedIds.has(block.id)) continue;
    const range = headingFoldRange(blocks, cursor);
    if (range && index > range.index && index < range.end) return true;
  }
  return false;
}

// -------------------------------------------------------------- table of contents

/** 目录块最多列出的标题数（与服务端 MAX_TOC_ENTRIES 一致）。 */
export const MAX_TOC_ENTRIES = 200;

/**
 * 标题文本 → 锚点基础形式：小写，字母/数字/CJK 之外的分隔符折叠成 `-`；
 * 空标题退回 `section`。与 server/apps/docs/model.ts 的 headingAnchorBase
 * 完全相同，保证前端目录与 HTML / Markdown 导出的链接目标一致。
 */
export function headingAnchorBase(text: string): string {
  const base = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return base || "section";
}

/**
 * 目录块渲染数据：从当前文档 heading 生成带层级、带唯一 anchor 的条目。
 * 与服务端 `extractToc` 输出一致（同一文档在两端的目录条目逐项相同）。
 */
export function buildTocEntries(content: DocContent, max = MAX_TOC_ENTRIES): DocTocEntry[] {
  const limit = Math.max(1, Math.min(MAX_TOC_ENTRIES, Math.trunc(max)));
  const used = new Set<string>();
  const entries: DocTocEntry[] = [];
  for (const entry of extractOutline(content)) {
    if (entries.length >= limit) break;
    const base = headingAnchorBase(entry.text);
    let anchor = base;
    let suffix = 1;
    while (used.has(anchor)) {
      suffix += 1;
      anchor = `${base}-${suffix}`;
    }
    used.add(anchor);
    entries.push({ blockId: entry.blockId, level: entry.level, text: entry.text, anchor, depth: entry.depth });
  }
  return entries;
}

// ---------------------------------------- 目录块设置（Batch 10，与服务端同一规则）
//
// `table_of_contents` 块只保存显示设置：levels（显示哪些标题层级）、hiddenHeadings
// （按标题文本隐藏）、showPageNumbers（HTML/打印导出页码；前端预览显示序号）与
// style（bullet/numbered/plain）。旧块没有这些字段时按默认值渲染。

export const TOC_LEVELS = [1, 2, 3, 4, 5, 6] as const;
export const DEFAULT_TOC_LEVELS: readonly number[] = [1, 2, 3];
export const TOC_STYLES: readonly TocStyle[] = ["bullet", "numbered", "plain"];
export const DEFAULT_TOC_STYLE: TocStyle = "bullet";
/** 隐藏标题列表上限（条数与单条文本长度）。 */
export const MAX_TOC_HIDDEN_HEADINGS = 30;
export const MAX_TOC_HIDDEN_HEADING_TEXT = 200;
export const TOC_STYLE_LABELS: Record<TocStyle, string> = {
  bullet: "项目符号",
  numbered: "数字编号",
  plain: "无符号",
};

/** 规范化后的目录块设置（全部字段都有值）。 */
export interface TocConfig {
  levels: number[];
  hiddenHeadings: string[];
  showPageNumbers: boolean;
  style: TocStyle;
}

/** 目录块设置的来源（DocBlock 只读子集）。 */
export type TocConfigSource = Pick<DocBlock, "levels" | "hiddenHeadings" | "showPageNumbers" | "style">;

/** 目录块设置补丁（withTocSettings 入参；undefined 表示不改）。 */
export interface TocSettingsPatch {
  levels?: number[];
  hiddenHeadings?: string[];
  showPageNumbers?: boolean;
  style?: TocStyle;
}

/** 层级规范化：只保留 1–6 的整数、去重、升序；空/非法输入回退缺省 [1,2,3]。 */
export function normalizeTocLevels(value: unknown): number[] {
  if (!Array.isArray(value)) return [...DEFAULT_TOC_LEVELS];
  const selected = new Set<number>();
  for (const item of value) {
    const numeric = typeof item === "string" && item.trim() ? Number(item) : item;
    if (typeof numeric !== "number" || !Number.isInteger(numeric)) continue;
    if (numeric >= 1 && numeric <= MAX_HEADING_LEVEL) selected.add(numeric);
  }
  if (!selected.size) return [...DEFAULT_TOC_LEVELS];
  return TOC_LEVELS.filter((level) => selected.has(level));
}

/** 隐藏标题规范化：只接受字符串；去控制字符 / 首尾空白、截断 200、去重、最多 30 条。 */
export function normalizeTocHiddenHeadings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item
      .replace(/\u0000/g, "")
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .trim()
      .slice(0, MAX_TOC_HIDDEN_HEADING_TEXT);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
    if (result.length >= MAX_TOC_HIDDEN_HEADINGS) break;
  }
  return result;
}

/** 条目样式规范化：非法值回退缺省 bullet。 */
export function normalizeTocStyle(value: unknown): TocStyle {
  return value === "numbered" || value === "plain" || value === "bullet" ? value : DEFAULT_TOC_STYLE;
}

/** 读取目录块设置（旧块缺省 = [1,2,3] 级、不隐藏、无页码、项目符号）。 */
export function tocConfigOf(source: TocConfigSource | null | undefined): TocConfig {
  return {
    levels: normalizeTocLevels(source?.levels),
    hiddenHeadings: normalizeTocHiddenHeadings(source?.hiddenHeadings),
    showPageNumbers: source?.showPageNumbers === true,
    style: normalizeTocStyle(source?.style),
  };
}

function sameTocLevels(levels: readonly number[], expected: readonly number[]): boolean {
  if (levels.length !== expected.length) return false;
  return levels.every((level, index) => level === expected[index]);
}

/** 目录条目过滤（纯函数）：按层级排序过滤 + 按标题文本精确隐藏；保持原顺序。 */
export function filterTocEntries(entries: readonly DocTocEntry[], config: TocConfig): DocTocEntry[] {
  const levels = new Set(config.levels);
  const hidden = new Set(config.hiddenHeadings);
  return entries.filter((entry) => levels.has(entry.level) && !hidden.has(entry.text.trim()));
}

/**
 * 返回应用目录设置后的新块（不修改入参）：缺省值删除字段，保证旧块 / 缺省块
 * 不携带冗余配置；异常值统一规范化（层级至少保留 1 个、隐藏标题去重限长）。
 */
export function withTocSettings(block: DocBlock, patch: TocSettingsPatch): DocBlock {
  const next: DocBlock = { ...block };
  const levels =
    patch.levels !== undefined ? normalizeTocLevels(patch.levels) : normalizeTocLevels(block.levels);
  if (sameTocLevels(levels, DEFAULT_TOC_LEVELS)) delete next.levels;
  else next.levels = levels;
  const hidden =
    patch.hiddenHeadings !== undefined
      ? normalizeTocHiddenHeadings(patch.hiddenHeadings)
      : normalizeTocHiddenHeadings(block.hiddenHeadings);
  if (hidden.length) next.hiddenHeadings = hidden;
  else delete next.hiddenHeadings;
  const showPageNumbers = patch.showPageNumbers !== undefined ? patch.showPageNumbers : block.showPageNumbers === true;
  if (showPageNumbers) next.showPageNumbers = true;
  else delete next.showPageNumbers;
  const style = patch.style !== undefined ? normalizeTocStyle(patch.style) : normalizeTocStyle(block.style);
  if (style === DEFAULT_TOC_STYLE) delete next.style;
  else next.style = style;
  return next;
}

// ------------------------------------------------------------------ time util

export function relativeTime(iso: string | undefined): string {
  const time = Date.parse(iso ?? "");
  if (!Number.isFinite(time)) return "";
  const diff = Date.now() - time;
  const minute = 60_000;
  if (diff < minute) return "刚刚";
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`;
  if (diff < 7 * 24 * 60 * minute) return `${Math.floor(diff / (24 * 60 * minute))} 天前`;
  const date = new Date(time);
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

export function formatDateTime(iso: string | undefined): string {
  const time = Date.parse(iso ?? "");
  if (!Number.isFinite(time)) return "";
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 本地内容哈希：判断是否有未保存修改。 */
export function contentSignature(content: DocContent): string {
  return JSON.stringify(content);
}
