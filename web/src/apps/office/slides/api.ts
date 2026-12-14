/**
 * 在线演示前端 HTTP 客户端。
 *
 * 复用共享 office client（统一 x-user 身份、错误信息与下载通道），只补上
 * slides 专属的端点。编辑器采用「本地即时修改 + 整稿 PATCH 自动保存」，
 * 结构性操作（新增页/元素）则调用服务端以获得版式引擎生成的初始元素。
 *
 * Round 5 乐观并发：所有写端点都支持可选 `expectedRevision`。POST/PATCH 放在
 * JSON body（契约字段），DELETE 放在 `x-office-revision` 头；过期时服务端
 * 返回 409，调用方用 `isRevisionConflict` 判断并重新拉取最新 deck。
 */
import { request } from "../../../api";
import { officeDownloadFile, officeGet, officePatch, officePost, officeUrl } from "../api";
import type { SlideComment, SlideCommentThread } from "./comments";
import { defaultShapeColors, isShapeKind } from "./shapes";
import type {
  DeckContent,
  DeckCreateResponse,
  DeckDetailResponse,
  DeckImportResponse,
  DeckImportStats,
  DeckItemSummary,
  DeckMutationResponse,
  DeckSize,
  DeckTrashResponse,
  CustomLayoutCreateResponse,
  CustomLayoutDeleteResponse,
  ElementMutationResponse,
  ElementPatch,
  CreateDeckInput,
  GroupMutationResponse,
  LayoutMutationResponse,
  SlideAiRequest,
  SlideAiResponse,
  SlideElement,
  SlideMutationResponse,
  TemplateCatalog,
  TemplateCategory,
  TemplateSummary,
  ThemeCatalog,
  UngroupMutationResponse,
} from "./types";

const base = (id: string): string => `/slides/${encodeURIComponent(id)}`;

/** DELETE 没有 JSON body：把 expectedRevision 放进 `x-office-revision` 头。 */
function revisionHeaders(expectedRevision: number | undefined): Record<string, string> | undefined {
  return expectedRevision === undefined ? undefined : { "x-office-revision": String(expectedRevision) };
}

/** POST/PATCH 把 expectedRevision 合进 JSON body（没有就不带，保持 LWW 兼容）。 */
function withExpected<T extends Record<string, unknown>>(body: T, expectedRevision: number | undefined): T {
  return expectedRevision === undefined ? body : { ...body, expectedRevision };
}

async function deleteWithRevision<T>(path: string, expectedRevision: number | undefined): Promise<T> {
  const headers = revisionHeaders(expectedRevision);
  return request<T>(officeUrl(path), { method: "DELETE", ...(headers ? { headers } : {}) });
}

function qs(params: Record<string, string | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === false) continue;
    search.set(key, value === true ? "1" : value);
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export async function fetchDeckList(
  options: { trashed?: boolean; folderId?: string; starred?: boolean; q?: string } = {},
): Promise<DeckItemSummary[]> {
  const params: Record<string, string | boolean | undefined> = {
    trashed: options.trashed,
    folder: options.folderId,
    starred: options.starred,
    q: options.q,
  };
  const body = await officeGet<{ ok: boolean; items: DeckItemSummary[] }>(`/slides${qs(params)}`);
  return body.items ?? [];
}

export async function fetchThemes(): Promise<ThemeCatalog> {
  const body = await officeGet<{ ok: boolean } & ThemeCatalog>("/slides/themes");
  return {
    themes: body.themes ?? [],
    layouts: body.layouts ?? [],
    transitions: body.transitions ?? [],
    sizes: body.sizes ?? [],
  };
}

export async function fetchTemplateCatalog(): Promise<TemplateCatalog> {
  const body = await officeGet<{ ok: boolean; templates: TemplateSummary[]; categories?: TemplateCategory[] }>("/slides/templates");
  return {
    templates: body.templates ?? [],
    categories: body.categories ?? [],
  };
}

export async function fetchTemplates(): Promise<TemplateSummary[]> {
  const catalog = await fetchTemplateCatalog();
  return catalog.templates;
}

export async function createDeck(input: CreateDeckInput): Promise<DeckCreateResponse> {
  return officePost<DeckCreateResponse>("/slides", input);
}

export async function getDeck(id: string): Promise<DeckDetailResponse> {
  return officeGet<DeckDetailResponse>(base(id));
}

export interface DeckPatch {
  title?: string;
  starred?: boolean;
  folderId?: string | null;
  deck?: DeckContent;
  theme?: string;
  size?: DeckSize;
  icon?: string;
  /** 乐观并发：客户端已知的版本号；不带则保持 last-writer-wins（仍会递增 revision）。 */
  expectedRevision?: number;
}

export async function patchDeck(id: string, patch: DeckPatch): Promise<DeckMutationResponse> {
  return officePatch<DeckMutationResponse>(base(id), patch);
}

export async function trashDeck(id: string, expectedRevision?: number): Promise<DeckTrashResponse> {
  return officePost<DeckTrashResponse>(`${base(id)}/trash`, withExpected({}, expectedRevision));
}

export async function restoreDeck(id: string, expectedRevision?: number): Promise<DeckTrashResponse> {
  return officePost<DeckTrashResponse>(`${base(id)}/restore`, withExpected({}, expectedRevision));
}

export async function deleteDeck(
  id: string,
  force = false,
  expectedRevision?: number,
): Promise<{ ok: boolean; trashed?: boolean; deleted?: boolean; revision?: number }> {
  return deleteWithRevision(`${base(id)}${force ? "?force=1" : ""}`, expectedRevision);
}

export async function duplicateDeck(id: string, expectedRevision?: number): Promise<DeckCreateResponse> {
  return officePost<DeckCreateResponse>(`${base(id)}/duplicate`, withExpected({}, expectedRevision));
}

export interface SlideInput {
  layout?: string;
  title?: string;
  subtitle?: string;
  bullets?: string[];
  notes?: string;
  background?: unknown;
  transition?: string;
  image?: string;
  index?: number;
  copyFrom?: string;
}

export async function addSlide(id: string, input: SlideInput, expectedRevision?: number): Promise<SlideMutationResponse> {
  return officePost<SlideMutationResponse>(`${base(id)}/slides`, withExpected(input as Record<string, unknown>, expectedRevision));
}

export async function updateSlide(
  id: string,
  slideId: string,
  patch: { layout?: string; notes?: string; background?: unknown; transition?: string; index?: number; hidden?: boolean },
  expectedRevision?: number,
): Promise<SlideMutationResponse> {
  return officePatch<SlideMutationResponse>(
    `${base(id)}/slides/${encodeURIComponent(slideId)}`,
    withExpected(patch as Record<string, unknown>, expectedRevision),
  );
}

export async function deleteSlide(id: string, slideId: string, expectedRevision?: number): Promise<DeckMutationResponse> {
  return deleteWithRevision<DeckMutationResponse>(`${base(id)}/slides/${encodeURIComponent(slideId)}`, expectedRevision);
}

// ---------------------------------------------------- 母版 / 布局样式（Round 6）

export interface LayoutStylePatch {
  background?: unknown;
  titleStyle?: Record<string, unknown> | null;
  bodyStyle?: Record<string, unknown> | null;
  accentColor?: string | null;
  /** Batch 10：占位符位置尺寸（角色传 null 移除；字段 null 恢复内置默认）。 */
  placeholders?: Record<string, unknown> | null;
}

/** 更新某个版式的母版样式（局部合并，字段 null 清除）。 */
export async function updateLayout(
  id: string,
  layoutId: string,
  patch: LayoutStylePatch,
  expectedRevision?: number,
): Promise<LayoutMutationResponse> {
  return officePatch<LayoutMutationResponse>(
    `${base(id)}/layouts/${encodeURIComponent(layoutId)}`,
    withExpected(patch as Record<string, unknown>, expectedRevision),
  );
}

/** 重置某个内置版式的母版样式（恢复到主题默认）。 */
export async function resetLayout(
  id: string,
  layoutId: string,
  expectedRevision?: number,
): Promise<LayoutMutationResponse> {
  return deleteWithRevision<LayoutMutationResponse>(`${base(id)}/layouts/${encodeURIComponent(layoutId)}`, expectedRevision);
}

// ------------------------------------------------- 自定义版式（Batch 15）

export interface CreateCustomLayoutInput {
  /** 可选 key（`custom:<slug>`）；缺省时服务端生成。 */
  key?: string;
  name: string;
  /** 基础内置版式 id。 */
  base: string;
}

/** 创建自定义版式：服务端从 base 克隆当前布局样式 / 占位符 / 页脚文本。 */
export async function createDeckLayout(
  id: string,
  input: CreateCustomLayoutInput,
  expectedRevision?: number,
): Promise<CustomLayoutCreateResponse> {
  return officePost<CustomLayoutCreateResponse>(
    `${base(id)}/layouts`,
    withExpected(input as unknown as Record<string, unknown>, expectedRevision),
  );
}

/**
 * 删除自定义版式（`DELETE /:id/layouts/custom:<slug>`）：使用它的页面回退到 base 版式。
 * 注意：同一个 DELETE 端点对**内置版式**仍是「重置母版样式」（Round 6 行为）。
 */
export async function deleteDeckLayout(
  id: string,
  layoutId: string,
  expectedRevision?: number,
): Promise<CustomLayoutDeleteResponse> {
  return deleteWithRevision<CustomLayoutDeleteResponse>(
    `${base(id)}/layouts/${encodeURIComponent(layoutId)}`,
    expectedRevision,
  );
}

/** 更新自定义版式（titleStyle / bodyStyle / placeholders / footerText / name）。 */
export async function updateDeckLayout(
  id: string,
  layoutId: string,
  patch: LayoutStylePatch & { name?: string },
  expectedRevision?: number,
): Promise<LayoutMutationResponse> {
  return officePatch<LayoutMutationResponse>(
    `${base(id)}/layouts/${encodeURIComponent(layoutId)}`,
    withExpected(patch as Record<string, unknown>, expectedRevision),
  );
}

export async function duplicateSlide(id: string, slideId: string, expectedRevision?: number): Promise<SlideMutationResponse> {
  return officePost<SlideMutationResponse>(
    `${base(id)}/slides/${encodeURIComponent(slideId)}/duplicate`,
    withExpected({}, expectedRevision),
  );
}

export async function reorderSlides(id: string, order: string[], expectedRevision?: number): Promise<DeckMutationResponse> {
  return officePost<DeckMutationResponse>(`${base(id)}/slides/reorder`, withExpected({ order }, expectedRevision));
}

export async function addElements(
  id: string,
  slideId: string,
  elements: ElementPatch[],
  expectedRevision?: number,
): Promise<ElementMutationResponse> {
  return officePost<ElementMutationResponse>(
    `${base(id)}/slides/${encodeURIComponent(slideId)}/elements`,
    withExpected({ elements }, expectedRevision),
  );
}

export async function updateElement(
  id: string,
  slideId: string,
  elementId: string,
  patch: ElementPatch,
  expectedRevision?: number,
): Promise<ElementMutationResponse> {
  return officePatch<ElementMutationResponse>(
    `${base(id)}/slides/${encodeURIComponent(slideId)}/elements/${encodeURIComponent(elementId)}`,
    withExpected({ patch }, expectedRevision),
  );
}

/** 设置元素动画（Round 4 专用端点；不传 order 时服务端自动排到本页最后；Batch 14 支持 startMode）。 */
export async function setElementAnimation(
  id: string,
  slideId: string,
  elementId: string,
  animation: {
    type: string;
    direction?: string;
    durationMs?: number;
    delayMs?: number;
    order?: number;
    startMode?: "after" | "with";
  },
  expectedRevision?: number,
): Promise<ElementMutationResponse> {
  return officePost<ElementMutationResponse>(
    `${base(id)}/slides/${encodeURIComponent(slideId)}/elements/${encodeURIComponent(elementId)}/animation`,
    withExpected({ animation }, expectedRevision),
  );
}

/** 清除元素入场动画。 */
export async function clearElementAnimation(
  id: string,
  slideId: string,
  elementId: string,
  expectedRevision?: number,
): Promise<ElementMutationResponse> {
  return deleteWithRevision<ElementMutationResponse>(
    `${base(id)}/slides/${encodeURIComponent(slideId)}/elements/${encodeURIComponent(elementId)}/animation`,
    expectedRevision,
  );
}

export async function deleteElement(
  id: string,
  slideId: string,
  elementId: string,
  expectedRevision?: number,
): Promise<DeckMutationResponse> {
  return deleteWithRevision<DeckMutationResponse>(
    `${base(id)}/slides/${encodeURIComponent(slideId)}/elements/${encodeURIComponent(elementId)}`,
    expectedRevision,
  );
}

/** 把同一页的多个元素组合成一个组合（子元素坐标保持绝对）。 */
export async function groupElements(
  id: string,
  slideId: string,
  elementIds: string[],
  expectedRevision?: number,
): Promise<GroupMutationResponse> {
  return officePost<GroupMutationResponse>(
    `${base(id)}/slides/${encodeURIComponent(slideId)}/elements/group`,
    withExpected({ elementIds }, expectedRevision),
  );
}

/** 取消组合，把子元素还原为独立元素。 */
export async function ungroupElements(
  id: string,
  slideId: string,
  groupId: string,
  expectedRevision?: number,
): Promise<UngroupMutationResponse> {
  return officePost<UngroupMutationResponse>(
    `${base(id)}/slides/${encodeURIComponent(slideId)}/elements/ungroup`,
    withExpected({ groupId }, expectedRevision),
  );
}

// ------------------------------------------------------ 评论线程（Batch 6）
// 评论是独立表：不写 deck、不推进 revision，因此不传 expectedRevision。

export interface SlideCommentQuery {
  /** 只看某一页的评论。 */
  slideId?: string;
  /** true = 只看已解决线程，false = 只看未解决线程。 */
  resolved?: boolean;
}

export interface AddSlideCommentInput {
  slideId?: string;
  elementId?: string;
  body: string;
  parentId?: string;
  author?: string;
  /** Batch 13：评论图片附件（≤4 张，已通过 `/api/office/uploads` 上传的本地 URL）。 */
  attachments?: Array<{ url: string; mime: string; size: number; name: string }>;
}

/** 共享图片上传端点返回：`url` 可直接写进评论附件。 */
export interface UploadedSlideImage {
  name: string;
  url: string;
  mime: string;
  size: number;
  kind: string;
}

/**
 * Batch 13：评论图片上传（复用通用 `POST /api/office/uploads`）。
 * 面板里先 FileReader 读成 data URL，服务端落盘到 `<user>/files/office-uploads/`
 * 返回 `/api/office/files/<name>.<ext>`；评论提交时服务端仍按真实文件再校验一次。
 */
export async function uploadSlideCommentImage(name: string, dataUrl: string): Promise<UploadedSlideImage> {
  return officePost<UploadedSlideImage>(`/uploads`, { name, dataUrl });
}

/** 按页序 + 时间列出评论线程（根评论带 replies）。 */
export async function fetchSlideComments(deckId: string, options: SlideCommentQuery = {}): Promise<SlideCommentThread[]> {
  // 注意 resolved=false 也要显式带上（通用的 qs() 会跳过 false 布尔值）。
  const params = new URLSearchParams();
  if (options.slideId) params.set("slideId", options.slideId);
  if (options.resolved !== undefined) params.set("resolved", options.resolved ? "1" : "0");
  const suffix = params.size ? `?${params.toString()}` : "";
  const body = await officeGet<{ ok: boolean; comments: SlideCommentThread[] }>(`${base(deckId)}/comments${suffix}`);
  return body.comments ?? [];
}

/** 发表评论；传 parentId 即为回复（回复继承父评论的页/元素）。 */
export async function addSlideComment(
  deckId: string,
  input: AddSlideCommentInput,
): Promise<{ comment: SlideComment; threadId: string }> {
  return officePost<{ ok: boolean; comment: SlideComment; threadId: string }>(`${base(deckId)}/comments`, input);
}

/** 解决 / 重新打开线程（只允许根评论）。 */
export async function updateSlideComment(
  deckId: string,
  commentId: string,
  input: { resolved: boolean },
): Promise<{ comment: SlideComment }> {
  return officePatch<{ ok: boolean; comment: SlideComment }>(
    `${base(deckId)}/comments/${encodeURIComponent(commentId)}`,
    input,
  );
}

/** 删除评论：删根评论级联删除回复。 */
export async function deleteSlideComment(
  deckId: string,
  commentId: string,
): Promise<{ deleted: boolean; repliesDeleted: number; wasRoot: boolean }> {
  return request<{ ok: boolean; deleted: boolean; repliesDeleted: number; wasRoot: boolean }>(
    officeUrl(`${base(deckId)}/comments/${encodeURIComponent(commentId)}`),
    { method: "DELETE" },
  );
}

// --------------------------------------------------- AI 演示助手（Batch 8）
/**
 * 只读 AI 调用：服务端从**已保存**的 deck 现算上下文（当前页 / 页标题列表 / 元素摘要），
 * 返回纯文本或结构化大纲；不写 deck、不推进 revision。调用前记得先落盘未保存的编辑。
 */
export async function runSlideAi(id: string, body: SlideAiRequest): Promise<SlideAiResponse> {
  return officePost<SlideAiResponse>(`${base(id)}/ai`, body);
}

/**
 * 导出并触发浏览器/Electron 下载。
 * Batch 11：HTML 默认跳过隐藏页；传 `includeHidden:true` 可包含并标记隐藏页
 * （PPTX 始终包含隐藏页，由服务端写成 PowerPoint 隐藏页）。
 * Batch 16：HTML 可带 `printTheme`（color / gray / dark），让导出文件的「打印」
 * 按当前打印主题输出；PPTX 忽略该参数（打印主题只影响 HTML / 浏览器打印）。
 */
export async function downloadDeck(
  id: string,
  format: "pptx" | "html",
  title: string,
  options: { includeHidden?: boolean; printTheme?: string } = {},
): Promise<void> {
  const suffix = format === "pptx" ? "pptx" : "html";
  const safe = title.trim().replace(/[\\/:*?"<>|]/g, "_").slice(0, 80) || "演示文稿";
  const hidden = format === "html" && options.includeHidden ? "&includeHidden=1" : "";
  const theme =
    format === "html" && options.printTheme && options.printTheme !== "color"
      ? `&printTheme=${encodeURIComponent(options.printTheme)}`
      : "";
  await officeDownloadFile(`${base(id)}/export?format=${suffix}${hidden}${theme}`, `${safe}.${suffix}`);
}

// ------------------------------------------------------------------ PPTX 导入

/** 单文件上限：与服务端 `PPTX_MAX_FILE_BYTES` 保持一致。 */
export const PPTX_IMPORT_MAX_BYTES = 15 * 1024 * 1024;
/**
 * 走 base64 JSON 契约的文件大小阈值。
 *
 * 服务端全局 `express.json` 上限是 6MB，base64 会膨胀约 4/3，因此小文件按契约
 * 发 JSON `{pptxBase64}`；超过阈值的大文件改用 `application/octet-stream` 直传
 * （服务端同一端点也接受二进制，见 slides.md），这样 15MB 以内的 PPTX 都能真正导入。
 */
export const PPTX_JSON_BASE64_MAX_BYTES = 3.5 * 1024 * 1024;

export interface ImportPptxOptions {
  title?: string;
  folderId?: string;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

/** 按契约用 base64 导入 PPTX（Agent 工具 / 小文件 UI 共用）。 */
export async function importPptxBase64(pptxBase64: string, options: ImportPptxOptions = {}): Promise<DeckImportResponse> {
  return officePost<DeckImportResponse>("/slides/import", {
    pptxBase64,
    ...(options.title ? { title: options.title } : {}),
    ...(options.folderId ? { folderId: options.folderId } : {}),
  });
}

/** 从本地文件导入 PPTX：小文件走 base64 JSON，大文件走二进制直传。 */
export async function importPptxFile(file: File, options: ImportPptxOptions = {}): Promise<DeckImportResponse> {
  if (!/\.pptx$/i.test(file.name)) throw new Error("只支持 .pptx 文件（PowerPoint 演示文稿）");
  if (!file.size) throw new Error("PPTX 文件为空");
  if (file.size > PPTX_IMPORT_MAX_BYTES) {
    throw new Error(`PPTX 文件不能超过 15MB（当前 ${Math.round((file.size / 1024 / 1024) * 10) / 10}MB）`);
  }
  const title = options.title ?? file.name.replace(/\.pptx$/i, "").slice(0, 200);
  if (file.size <= PPTX_JSON_BASE64_MAX_BYTES) {
    const dataUrl = await readFileAsDataUrl(file);
    const comma = dataUrl.indexOf(",");
    const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : "";
    return importPptxBase64(base64, { ...options, title });
  }
  const query = new URLSearchParams();
  if (title) query.set("title", title);
  if (options.folderId) query.set("folderId", options.folderId);
  const suffix = query.size ? `?${query.toString()}` : "";
  return request<DeckImportResponse>(officeUrl(`/slides/import${suffix}`), {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: await file.arrayBuffer(),
  });
}

/** Batch 7：PPTX 导入统计的中文摘要（列表页导入提示与测试共用；旧响应无 stats 时返回空串）。 */
export function importStatsSummary(stats?: DeckImportStats | null): string {
  if (!stats) return "";
  return `切换 ${stats.transitions} 处 / 动画 ${stats.animations} 个 / 分节 ${stats.sections} 个`;
}

/** 工具栏插入元素时使用的默认元素（缺省坐标由服务端自动排布）。 */
export function defaultElementFor(kind: string): ElementPatch {
  switch (kind) {
    case "rect":
      return { type: "shape", shape: "roundRect", fill: "#dfe7f3", stroke: "#9db4c9", strokeWidth: 1 };
    case "ellipse":
      return { type: "shape", shape: "ellipse", fill: "#2f7cf6" };
    case "line":
      return { type: "shape", shape: "line", stroke: "#2f7cf6", strokeWidth: 3 };
    case "arrow":
      return { type: "shape", shape: "arrow", fill: "#2f7cf6" };
    case "image":
      return { type: "image", src: "" };
    case "table":
      return {
        type: "table",
        rows: [
          ["指标", "数值", "说明"],
          ["营收", "100", "示例数据"],
          ["成本", "60", "示例数据"],
        ],
        colWidths: [2, 1, 2],
        header: true,
        style: { align: "left" },
      };
    case "chart":
      return {
        type: "chart",
        chartType: "bar",
        title: "图表标题",
        legend: true,
        data: {
          labels: ["一月", "二月", "三月"],
          series: [{ name: "系列 1", values: [12, 20, 15] }],
        },
      };
    case "text":
      return { type: "text", text: "双击编辑文本" };
    default:
      break;
  }
  // Batch 2：形状选择器里的任意形状（32 种）都按形状默认样式插入。
  if (isShapeKind(kind)) {
    const colors = defaultShapeColors(kind);
    return {
      type: "shape",
      shape: kind,
      ...(colors.fill !== "transparent" ? { fill: colors.fill } : {}),
      ...(colors.stroke ? { stroke: colors.stroke, strokeWidth: 1 } : {}),
    };
  }
  return { type: "text", text: "双击编辑文本" };
}

/** 按元素类型生成一个可读的默认名称（属性面板标题用）。 */
export function elementTypeLabel(element: SlideElement): string {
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
