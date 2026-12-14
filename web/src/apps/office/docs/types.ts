/**
 * 在线文档前端类型：与 server/apps/docs/model.ts、service.ts 的载荷保持一致。
 */
import type { OfficeItemSummary } from "../types";

export type BlockType =
  | "paragraph"
  | "heading"
  | "bulleted_list"
  | "numbered_list"
  | "todo"
  | "quote"
  | "callout"
  | "code"
  | "divider"
  | "image"
  | "file"
  | "embed"
  | "table"
  | "toggle"
  | "bookmark"
  | "table_of_contents"
  | "columns"
  | "equation"
  | "subpage_list"
  | "quote_container";

export type Align = "left" | "center" | "right" | "justify";
export type CalloutTone =
  | "blue"
  | "green"
  | "yellow"
  | "red"
  | "purple"
  | "gray"
  | "cyan"
  | "teal"
  | "lime"
  | "orange"
  | "pink"
  | "indigo"
  | "brown"
  | "slate";
/** 内嵌块类型（与服务端 EmbedKind 一致）。 */
export type EmbedKind = "video" | "web";
/** 多段落引用容器样式（Batch 16，与服务端 QuoteContainerStyle 一致）。 */
export type QuoteContainerStyle = "default" | "note" | "warning" | "tip";
/** 图片对齐（Batch 2）：只允许 left / center / right。 */
export type ImageAlign = "left" | "center" | "right";

/** 图片裁剪（Batch 4）：四边各 0–90 的整数百分比，左右/上下合计 ≤90。 */
export interface ImageCrop {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** 图片蒙版（Batch 4）：矩形（默认）/ 圆角 / 圆形。 */
export type ImageMask = "rect" | "rounded" | "circle";

/** 目录块条目样式（Batch 10）：项目符号 / 数字编号 / 无符号。 */
export type TocStyle = "bullet" | "numbered" | "plain";

/** 图片区域评论矩形（Batch 6）：四值都是相对图片显示区域的 0–1 比例。 */
export interface ImageCommentRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 图片区域评论锚点（Batch 6）：评论挂到某个 image 块的一块矩形区域。 */
export interface ImageCommentAnchor {
  blockId: string;
  rect: ImageCommentRect;
}

/** 图标尺寸 / 位置（Batch 4，存于 DocContent.meta）。 */
export type DocIconSize = "sm" | "md" | "lg";
export type DocIconPosition = "left" | "top";

/** 整篇翻译目标语言（Batch 11，与服务端 DocTranslationTarget 一致）。 */
export type DocTranslationTarget = "zh" | "en";

/**
 * 整篇 AI 翻译来源（Batch 11，存于 `DocContent.meta.translatedFrom`）：
 * 翻译生成的是新文档副本，文档列表据此显示「译文」徽标。
 */
export interface DocTranslationMeta {
  sourceDocId: string;
  target: DocTranslationTarget;
  translatedAt: string;
}

/** 文档级元信息（Batch 4 / Batch 11）：锁定 + 图标展示偏好 + 译文来源。 */
export interface DocMeta {
  lock?: boolean;
  iconSize?: DocIconSize;
  iconPosition?: DocIconPosition;
  /** Batch 11：整篇翻译副本的原文 id / 目标语言 / 翻译时间。 */
  translatedFrom?: DocTranslationMeta;
}

/** 行内提及（Batch 2）：@文档（可点击打开）或 @用户（仅展示）。 */
export type Mention =
  | { kind: "doc"; id: string; title: string }
  | { kind: "user"; name: string };

/**
 * 评论 @提及（Batch 7）：评论正文是纯文本，@ 提及用占位 token 表达：
 * `@{user:名字}` / `@{doc:文档id:标题}` / `@{all}`（@所有人，Batch 8），
 * 与服务端 model.ts 同一套转义与校验规则。
 */
export type CommentMention =
  | { kind: "user"; name: string }
  | { kind: "doc"; id: string; title: string }
  | { kind: "all" };

/** 评论正文片段：纯文本或一个提及（评论面板渲染胶囊用）。 */
export type CommentBodyPart = { kind: "text"; text: string } | { kind: "mention"; mention: CommentMention };

/**
 * 评论富文本片段（Batch 14，与服务端 `parseCommentRichText` 一致）：正文是受限 Markdown
 * 子集（粗 / 斜 / 删除线 / 行内代码 / http(s) 链接 / 换行 + @提及 token），前端按 kind
 * 生成 React 节点渲染（**不使用 innerHTML / dangerouslySetInnerHTML**）。
 */
export type DocCommentRichSegmentKind = "text" | "bold" | "italic" | "strike" | "code" | "link" | "mention";

export interface DocCommentRichSegment {
  kind: DocCommentRichSegmentKind;
  /** 可见文本（mention 为 `@名字` / `@标题` / `@所有人`，link 为显示文字）。 */
  text: string;
  /** 仅 link：已校验 http/https 的 URL。 */
  url?: string;
  /** 仅 mention：结构化提及。 */
  mention?: CommentMention;
}

/** 评论富文本解析结果（与服务端 `CommentRichTextParse` 字段一致）。 */
export interface CommentRichTextParse {
  /** 规范化后的 Markdown 原文（评论可编辑时预填的就是它）。 */
  text: string;
  segments: DocCommentRichSegment[];
  mentions: CommentMention[];
  /** 被降级为纯文本的构造数（非法提及 token / 未闭合标记 / 非法链接）。 */
  invalid: number;
}

/** 评论 @提及解析结果（与服务端 `parseCommentMentions` 一致）。 */
export interface CommentMentionParse {
  /** 规范化后的正文（合法 token 重新序列化，非法 token 保留为纯文本）。 */
  text: string;
  /** 按出现顺序提取的提及（重复保留）。 */
  mentions: CommentMention[];
  /** 被降级为纯文本的非法 token 数。 */
  invalid: number;
}

/** 行内脚注（Batch 5）：text ≤500，编号按正文出现顺序生成。 */
export interface Footnote {
  id: string;
  text: string;
}

/** 行内日期提醒（Batch 5）：at 为本地墙钟 ISO 分钟串（YYYY-MM-DDTHH:mm），text ≤200。 */
export interface Reminder {
  at: string;
  text?: string;
  done?: boolean;
}

/** AI 写作助手动作（Batch 5 四动作 + Batch 8 生成大纲 / 改写，与服务端 ai.ts 一致）。 */
export type DocsAiAction = "summarize" | "continue" | "polish" | "translate" | "outline" | "rewrite";

/** AI 写作助手请求体：正文由服务端从当前文档生成，客户端只传选区/指令。 */
export interface DocAiRequest {
  action: DocsAiAction;
  selection?: string;
  instruction?: string;
  target?: "zh" | "en";
}

/** AI 写作助手响应（成功）。 */
export interface DocAiResponse {
  ok: true;
  action: DocsAiAction;
  text: string;
  model: string;
}

/** 「与文档对话」多轮历史的一条消息（Batch 13，最近 6 轮 / 每条 ≤4000 字）。 */
export interface DocAskHistoryMessage {
  role: "user" | "assistant";
  text: string;
}

/** 「与文档对话」引用块（Batch 13）：blockId 用于点击定位，score 是服务端确定性检索得分。 */
export interface DocAskCitation {
  blockId: string;
  text: string;
  score: number;
}

/**
 * 「与文档对话」请求体（Batch 13）：问题由服务端检索文档引用后回答；正文由服务端
 * 从当前文档读取，客户端只传问题 / 选区 / 最近 6 轮历史。`insert` 仅为协议占位
 * （端点只读，插入走块写入 + expectedRevision）。
 */
export interface DocAskRequest {
  question: string;
  selection?: string;
  history?: DocAskHistoryMessage[];
  insert?: false;
}

/** 「与文档对话」响应（成功）：answer 已清洗（去寒暄 / 围栏，≤20k 字符）。 */
export interface DocAskResponse {
  ok: true;
  answer: string;
  model: string;
  citations: DocAskCitation[];
  /** 实际拼入提示词的字符数（system + user）。 */
  usedChars: number;
}

/**
 * 整篇 AI 翻译请求（Batch 11）：`target` 缺省按正文语言自动判断；`title` 可选，
 * 缺省用 AI 翻译标题或「原标题 + 语言后缀」；`expectedRevision` 可防止原文在
 * 翻译期间被改（过期 409）。
 */
export interface DocTranslateRequest {
  target?: DocTranslationTarget;
  title?: string;
  expectedRevision?: number;
}

/** 译文副本的体量统计（与服务端 DocsTranslateStats 一致）。 */
export interface DocTranslateStats {
  blocks: number;
  chars: number;
  words: number;
  bytes: number;
}

/** 整篇 AI 翻译响应（成功）：`item` 是新文档副本，原文不变。 */
export interface DocTranslateResponse {
  ok: true;
  item: DocsItem;
  warnings: string[];
  sourceDocId: string;
  translatedTitle: string;
  stats: DocTranslateStats;
  model: string;
}

/** 表格单元格样式（颜色走服务端白名单校验）。 */
export interface TableCellStyle {
  bg?: string;
  color?: string;
  align?: Align;
}

/** 文档页面设置（与服务端 DocPage 一致）。 */
export type DocPageSize = "A4" | "A3" | "Letter";
export type DocPageOrientation = "portrait" | "landscape";
export type DocPageMargin = "narrow" | "normal" | "wide";

export interface DocPage {
  size: DocPageSize;
  orientation: DocPageOrientation;
  margin: DocPageMargin;
  /** 页眉纯文本（≤200，支持 `{title}` / `{page}` 变量；Batch 2，Batch 15 起旧文档回退）。 */
  header?: string;
  /** 页脚纯文本（≤200，支持 `{title}` / `{page}` 变量；Batch 2，Batch 15 起旧文档回退）。 */
  footer?: string;
}

/**
 * 页面设置（Batch 15，存于 `DocContent.pageSetup`）：页眉 / 页脚文本 + 页码开关与
 * 起始页。与服务端 `DocPageSetup` 一致；旧文档没有该字段时回退 `page.header/footer`。
 */
export interface DocPageSetup {
  headerText?: string;
  footerText?: string;
  showPageNumbers?: boolean;
  startPage?: number;
}

export interface InlineSpan {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  highlight?: boolean;
  color?: string;
  bg?: string;
  /** 行内字号（px，12–32 整数，对标飞书字号选择器）。 */
  fontSize?: number;
  link?: string;
  /** 行内公式 LaTeX（与 text 互斥，text 恒为空串；Batch 2）。 */
  equation?: string;
  /** 行内提及 @文档 / @用户（与 text 互斥，text 恒为空串；Batch 2）。 */
  mention?: Mention;
  /** 行内脚注（与 text 互斥；Batch 5）。 */
  footnote?: Footnote;
  /** 行内日期提醒（与 text 互斥；Batch 5）。 */
  reminder?: Reminder;
}

export interface DocBlock {
  id: string;
  type: BlockType;
  align?: Align;
  indent?: number;
  spans?: InlineSpan[];
  children?: DocBlock[];
  /** heading 1-6（Batch 15 从 1-4 扩展）。 */
  level?: number;
  checked?: boolean;
  language?: string;
  text?: string;
  emoji?: string;
  tone?: CalloutTone;
  src?: string;
  alt?: string;
  /** 图片显示宽度（Batch 2：1–100 的百分比）。 */
  width?: number;
  /** 图片说明文字（Batch 2：≤300，显示在图片下方）。 */
  caption?: string;
  /** 图片裁剪（Batch 4）：四边百分比（0–90，左右/上下合计 ≤90）。 */
  crop?: ImageCrop;
  /** 图片蒙版（Batch 4）：rect（默认）/ rounded / circle。 */
  mask?: ImageMask;
  /** 公式块 LaTeX 源码（Batch 2，仅 equation 块）。 */
  latex?: string;
  url?: string;
  title?: string;
  description?: string;
  /** file（文件 / 附件块）。 */
  name?: string;
  mime?: string;
  size?: number;
  /** embed（视频 / 内嵌网页块）。 */
  kind?: EmbedKind;
  /** table */
  header?: boolean;
  headerColumn?: boolean;
  rows?: string[][];
  colWidths?: number[];
  cellStyles?: Record<string, TableCellStyle>;
  /** 合并单元格，形如 "A1:B2"（左上:右下，行列从 1 开始）。 */
  merges?: string[];
  /** 折叠块是否展开；引用容器（Batch 16）同样用它折叠子块（缺省展开）。 */
  expanded?: boolean;
  /** 分栏块：2–5 栏，每栏一组普通块（栏内不能再嵌套 columns）。 */
  columns?: DocBlock[][];
  /** 分栏宽度比例（规范化后总和 100）。 */
  widthRatios?: number[];
  /** 子页面列表块（Batch 9）：显示层级 1（直接子页面，缺省）/ 2（再显示一层孙页面）。 */
  showDepth?: 1 | 2;
  /** 子页面列表块：没有子页面时隐藏整个块（缺省 false = 显示空态与新建按钮）。 */
  hideEmpty?: boolean;
  /** 目录块（Batch 10）：显示哪些标题层级（1–6 子集，缺省 [1,2,3]）。 */
  levels?: number[];
  /** 目录块：按标题文本隐藏的目录条目（≤30 条，单条 ≤200）。 */
  hiddenHeadings?: string[];
  /** 目录块：HTML / 打印导出显示页码（前端预览显示序号），缺省 false。 */
  showPageNumbers?: boolean;
  /** 目录块：条目样式（缺省 bullet）；引用容器（Batch 16）：default / note / warning / tip。 */
  style?: TocStyle | QuoteContainerStyle;
}

export interface DocContent {
  schema: 1;
  blocks: DocBlock[];
  /** 页面设置（纸张/方向/页边距 + 旧页眉页脚）；缺省按 A4 / 纵向 / normal 处理。 */
  page?: DocPage;
  /** 页面设置（Batch 15）：页眉 / 页脚文本 + 页码开关与起始页；旧文档没有该字段照常工作。 */
  pageSetup?: DocPageSetup;
  /** 父页面 id（Batch 3 页面树）；缺省为根页面。 */
  parentId?: string;
  /** 文档级元信息（Batch 4）：锁定与图标展示偏好；旧文档没有该字段照常工作。 */
  meta?: DocMeta;
  /** 同父级页面排序号（Batch 9，页面树拖拽排序）；旧文档没有该字段 = 按更新时间倒序。 */
  treeOrder?: number;
}

/** 页面树节点（`GET /api/office/docs/tree`）：列表项 + 层级 + 子页面。 */
export interface DocTreeNode extends DocsItem {
  depth: number;
  children: DocTreeNode[];
}

/** 子页面节点（Batch 9 `GET /docs/:id/subpages?depth=2`）：子页面列表块显示两层。 */
export interface DocSubpageNode extends DocsItem {
  children?: DocSubpageNode[];
}

export interface DocsItem extends OfficeItemSummary {
  app: "docs";
  /**
   * 乐观并发版本（Round 5）：每次写入 +1；编辑器保存时回传 expectedRevision，
   * 过期由服务端返回 409，前端刷新最新内容而不是覆盖别人的修改。
   */
  revision: number;
  cover?: string;
  trashed: boolean;
  trashedAt?: string;
  words: number;
  blockCount: number;
  versionCount?: number;
  commentCount?: number;
  resolvedCommentCount?: number;
  /** 父页面 id（Batch 3 页面树）；根页面没有该字段。 */
  parentId?: string;
  /** 同父级排序号（Batch 9 页面树拖拽排序）；旧文档没有该字段 = 按更新时间倒序。 */
  treeOrder?: number;
  /** 文档锁定（Batch 4）：锁定时正文只读；评论/版本/导出/复制仍可用。 */
  locked?: boolean;
}

/** 模板分类（GET /api/office/docs/templates；Batch 4）。 */
export interface DocTemplateCategory {
  id: string;
  label: string;
  description: string;
}

/** 模板定义（Markdown 初始内容；新建时走 POST /docs {markdown}）。 */
export interface DocTemplateDef {
  id: string;
  name: string;
  description: string;
  icon: string;
  title: string;
  category: string;
  markdown: string;
}

export interface DocTemplateCatalog {
  categories: DocTemplateCategory[];
  total: number;
  templates: DocTemplateDef[];
}

/** 评论图片附件（Batch 8）：url 为 `/api/office/files/<name>.<ext>`，与服务端 CommentAttachment 一致。 */
export interface DocCommentAttachment {
  url: string;
  mime: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  /** 字节数（1–5MB）。 */
  size: number;
  /** 展示名（≤200）。 */
  name: string;
}

export interface DocComment {
  id: string;
  docId: string;
  /** 根评论为空；回复指向所属根评论。 */
  parentId?: string;
  blockId?: string;
  anchorText?: string;
  /** 图片区域锚点（Batch 6，旧评论没有该字段）：rect 为相对图片显示区域的 0–1 比例。 */
  anchor?: ImageCommentAnchor;
  /** 图片附件（Batch 8，旧评论没有该字段）：≤4 张本地图片。 */
  attachments?: DocCommentAttachment[];
  author: string;
  /** 评论正文：受限 Markdown 子集（Batch 14）+ @提及 token；存储保持 Markdown 原文。 */
  body: string;
  /** 服务端解析好的富文本片段（Batch 14；旧数据 / 旧客户端可忽略，前端会本地兜底解析）。 */
  segments?: DocCommentRichSegment[];
  resolved: boolean;
  createdAt: string;
  updatedAt: string;
  /** 列表接口返回的线程结构：根评论带 replies（按时间升序），回复没有该字段。 */
  replies?: DocComment[];
}

/** 文档大纲条目（与 server/apps/docs/model.ts 的 extractOutline 一致）。 */
export interface DocOutlineEntry {
  blockId: string;
  level: number;
  text: string;
  depth: number;
}

/** 目录块条目（与 server/apps/docs/model.ts 的 extractToc 一致：anchor 规则相同）。 */
export interface DocTocEntry {
  blockId: string;
  level: number;
  text: string;
  anchor: string;
  depth: number;
}

/** 图片本地上传结果。 */
export interface UploadedImageInfo {
  name: string;
  url: string;
  mime: string;
  size: number;
  kind: "png" | "jpeg" | "webp" | "gif";
}

/** 通用文件上传结果。 */
export interface UploadedFileInfo {
  /** 落盘文件名（随机 id + 扩展名）。 */
  name: string;
  /** 原始显示名（服务端已清洗）。 */
  displayName: string;
  url: string;
  mime: string;
  size: number;
  ext: "pdf" | "docx" | "xlsx" | "pptx" | "zip" | "txt" | "csv" | "md" | "png" | "jpg" | "jpeg" | "gif" | "webp";
}

export interface DocVersionMeta {
  id: string;
  docId: string;
  title: string;
  label?: string;
  createdAt: string;
  size: number;
}

export interface DocStats {
  words: number;
  chars: number;
  blocks: number;
  readingMinutes: number;
}

export interface DocStatsResponse {
  stats: DocStats;
  comments: number;
  resolvedComments: number;
  versions: number;
}

export interface DocDetail {
  item: DocsItem;
  content: DocContent;
}

export interface DocPatchResponse extends DocDetail {
  /** 本次写入后的新版本（服务端顶层 revision；旧载荷可能缺失）。 */
  revision?: number;
  versioned: boolean;
  warnings: string[];
}

export interface DocListResponse {
  items: DocsItem[];
  trashed: boolean;
  total: number;
}

export type DocExportFormat = "md" | "html" | "docx";

// ------------------------------------------------ 版本对比（Batch 3）

/** 对比的一侧：当前正文或某个历史版本（与 server/apps/docs/diff.ts 一致）。 */
export interface DocDiffSide {
  kind: "current" | "version";
  id: string;
  title?: string;
  label?: string;
  createdAt?: string;
  updatedAt?: string;
  revision?: number;
}

export type DocDiffBlockKind = "added" | "removed" | "modified" | "same";

export interface DocTextDiffPart {
  kind: "same" | "added" | "removed";
  text: string;
}

export interface DocDiffBlock {
  kind: DocDiffBlockKind;
  blockId: string;
  type: BlockType;
  path: string;
  depth: number;
  before?: DocBlock;
  after?: DocBlock;
  textDiff?: DocTextDiffPart[];
  fields?: string[];
}

export interface DocDiffSummary {
  added: number;
  removed: number;
  modified: number;
}

/** `GET /docs/:id/versions/:versionId/diff` 的返回载荷。 */
export interface DocVersionDiff {
  from: DocDiffSide;
  to: DocDiffSide;
  blocks: DocDiffBlock[];
  summary: DocDiffSummary;
}
