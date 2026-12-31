/**
 * 在线演示（对标飞书演示）——内容模型与校验层。
 *
 * 画布是固定的 16:9 960×540 像素，元素坐标就是画布像素。所有从 HTTP / Agent
 * 工具进来的数据都先经过本模块规范化：枚举收敛、数字钳制、文本截断、id 去重、
 * 图片地址白名单（只允许 http(s) 与 data:image base64）。这样上层服务与导出器
 * 永远只面对一个形状完全确定的 `DeckContent`，不会再出现 NaN 坐标或半个元素。
 *
 * 本模块不依赖数据库、Express 或 pptxgenjs，便于单元测试。
 */
import { uid } from "../../clock.js";
import { cleanText, intValue, numberValue, pickEnum, rawText } from "../util.js";

export const SLIDES_SCHEMA = 1 as const;

/** 默认 16:9 画布；元素坐标单位 = 画布像素。 */
export const CANVAS = { width: 960, height: 540 } as const;

/** 画布尺寸约束：宽 480–1920、高 360–1200，且宽高比必须落在合理区间。 */
export const MIN_CANVAS_WIDTH = 480;
export const MAX_CANVAS_WIDTH = 1_920;
export const MIN_CANVAS_HEIGHT = 360;
export const MAX_CANVAS_HEIGHT = 1_200;
export const MIN_CANVAS_ASPECT = 0.8;
export const MAX_CANVAS_ASPECT = 2.4;

/** 新建/切换画布比例时使用的预设（GET /api/office/slides/themes 会下发）。 */
export const SIZE_PRESETS: ReadonlyArray<{ id: string; label: string; width: number; height: number }> = [
  { id: "16:9", label: "16:9 宽屏", width: 960, height: 540 },
  { id: "4:3", label: "4:3 标准", width: 960, height: 720 },
  { id: "16:10", label: "16:10", width: 960, height: 600 },
];

/** 组合元素：children 使用绝对画布坐标；最多 3 层嵌套、每层 100 个子元素。 */
export const MAX_GROUP_DEPTH = 3;
export const MAX_GROUP_CHILDREN = 100;

export const MAX_SLIDES = 300;
export const MAX_ELEMENTS_PER_SLIDE = 200;
export const MAX_PARAGRAPHS = 80;
export const MAX_RUNS_PER_PARAGRAPH = 60;
export const MAX_RUN_TEXT = 2_000;
export const MAX_PARAGRAPH_TEXT = 20_000;
export const MAX_ELEMENT_TEXT = 60_000;
export const MAX_NOTES = 4_000;
/**
 * Batch 6：幻灯片 / 元素评论（独立表，不进入 deck JSON）。
 * 正文 ≤ 4000 字、作者名 ≤ 60 字、单份演示最多 300 条（含回复）。
 */
export const MAX_COMMENT_BODY = 4_000;
export const MAX_COMMENT_AUTHOR = 60;
export const MAX_COMMENTS_PER_DECK = 300;
/**
 * Batch 13：评论图片附件（独立表 `attachments_json` 列，旧评论为 NULL 兼容）。
 * 单条评论 ≤4 张、单张 ≤5MB、仅 png/jpeg/webp/gif；URL 只允许本应用上传地址
 * `/api/office/files/<name>.<ext>`（data URL 由服务层先落盘再规范化）。
 */
export const MAX_COMMENT_ATTACHMENTS = 4;
export const MAX_COMMENT_ATTACHMENT_SIZE = 5 * 1024 * 1024;
export const COMMENT_ATTACHMENT_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type CommentAttachmentMime = (typeof COMMENT_ATTACHMENT_MIMES)[number];

/** 评论图片附件（Batch 13）：缩略图 url + MIME + 字节数 + 展示名。 */
export interface CommentAttachment {
  /** 本应用上传读取地址 `/api/office/files/<name>.<ext>`。 */
  url: string;
  mime: CommentAttachmentMime;
  /** 解码后的字节数（1–5MB）。 */
  size: number;
  /** 展示名（≤200，仅用于缩略图 alt / title，不参与 URL）。 */
  name: string;
}

const COMMENT_ATTACHMENT_URL_RE = /^\/api\/office\/files\/[A-Za-z0-9_-]{1,80}\.(png|jpe?g|webp|gif)$/i;
const COMMENT_ATTACHMENT_DATA_URL_RE = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;
const COMMENT_ATTACHMENT_MIME_BY_EXT: Record<string, CommentAttachmentMime> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};
/** 附件展示名上限（与文件块展示名一致，不参与落盘路径）。 */
export const MAX_ATTACHMENT_NAME = 200;

/** 按扩展名取评论附件 MIME（`jpg` 归一为 `image/jpeg`）；未知扩展名返回 undefined。 */
export function commentAttachmentMimeFromUrl(value: unknown): CommentAttachmentMime | undefined {
  if (typeof value !== "string") return undefined;
  const match = /\.([A-Za-z]{2,4})(?:[?#].*)?$/.exec(value.trim());
  return match ? COMMENT_ATTACHMENT_MIME_BY_EXT[match[1]!.toLowerCase()] : undefined;
}

/** 本地附件 URL 校验：只接受 `/api/office/files/<name>.<png|jpg|jpeg|webp|gif>`。 */
export function sanitizeCommentAttachmentUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const url = value.trim();
  return COMMENT_ATTACHMENT_URL_RE.test(url) ? url : undefined;
}

/**
 * 解析图片 data URL（纯函数，不做 I/O）：返回 `{dataUrl, mime, size}`，
 * `size` 按 base64 长度精确换算（去掉空白与 padding）。非图片 / 非法 / 空内容返回 undefined。
 */
export function parseCommentAttachmentDataUrl(
  value: unknown,
): { dataUrl: string; mime: CommentAttachmentMime; size: number } | undefined {
  if (typeof value !== "string") return undefined;
  const dataUrl = value.trim();
  const match = COMMENT_ATTACHMENT_DATA_URL_RE.exec(dataUrl);
  if (!match) return undefined;
  const base64 = match[2]!.replace(/\s+/g, "");
  if (!base64) return undefined;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const size = Math.floor((base64.length * 3) / 4) - padding;
  if (size <= 0) return undefined;
  return { dataUrl, mime: COMMENT_ATTACHMENT_MIME_BY_EXT[match[1]!.toLowerCase()]!, size };
}

/** 清洗附件展示名：去掉控制字符、折叠空白、截断到 200 字；空串返回 undefined。 */
export function sanitizeAttachmentName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return name ? name.slice(0, MAX_ATTACHMENT_NAME) : undefined;
}

/**
 * 规范化一个已经落盘的图片附件（纯函数）：url 必须是本地上传地址；MIME 缺省按扩展名推断、
 * 显式声明时必须与扩展名一致；size 必须是 1–5MB 的整数；name 清洗后为空时用文件名兜底。
 * 任何非法返回 undefined（服务层据此给带序号的 400 中文错误）。
 */
export function sanitizeCommentAttachment(raw: unknown): CommentAttachment | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const url = sanitizeCommentAttachmentUrl(value.url);
  if (!url) return undefined;
  const urlMime = commentAttachmentMimeFromUrl(url);
  if (!urlMime) return undefined;
  const declared = typeof value.mime === "string" ? value.mime.trim().toLowerCase() : "";
  if (declared && declared !== urlMime) return undefined;
  const rawSize = Number(value.size);
  if (!Number.isInteger(rawSize) || rawSize <= 0 || rawSize > MAX_COMMENT_ATTACHMENT_SIZE) return undefined;
  const name = sanitizeAttachmentName(value.name) || url.slice(url.lastIndexOf("/") + 1);
  return { url, mime: urlMime, size: rawSize, name: name.slice(0, MAX_ATTACHMENT_NAME) };
}

/**
 * 解析数据库 `attachments_json`（旧评论 / 没有附件为 NULL → undefined；坏 JSON / 非法条目
 * 逐条容错，避免一条坏数据让整个评论列表打挂）。
 */
export function parseCommentAttachments(raw: unknown): CommentAttachment[] | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (!Array.isArray(value)) return undefined;
  const attachments: CommentAttachment[] = [];
  for (const item of value.slice(0, MAX_COMMENT_ATTACHMENTS)) {
    const attachment = sanitizeCommentAttachment(item);
    if (attachment) attachments.push(attachment);
  }
  return attachments.length ? attachments : undefined;
}

/** 附件中文摘要（评论面板 / Agent 工具展示用）：`2 张图片（1.2MB）`。 */
export function commentAttachmentsLabel(attachments: readonly CommentAttachment[] | undefined): string {
  if (!attachments?.length) return "";
  const total = attachments.reduce((sum, item) => sum + item.size, 0);
  const size =
    total >= 1024 * 1024 ? `${(total / (1024 * 1024)).toFixed(1)}MB` : `${Math.max(1, Math.round(total / 1024))}KB`;
  return `${attachments.length} 张图片（${size}）`;
}

export const MAX_TABLE_ROWS = 60;
export const MAX_TABLE_COLS = 20;
export const MAX_TABLE_CELL = 800;
export const MAX_CHART_LABELS = 80;
export const MAX_CHART_SERIES = 12;
export const MAX_CHART_VALUES = 200;
/** Batch 4：一份演示最多 50 个分节；节名 ≤ 80 字。 */
export const MAX_SECTIONS = 50;
export const MAX_SECTION_NAME = 80;
/** Batch 11：布局页脚占位符文本上限（页脚通常是一句话或页码模板，不需要很长）。 */
export const MAX_FOOTER_TEXT = 200;

// ------------------------------------------------- Batch 12：自动放映 / 页码
/**
 * 自动放映（Kiosk / auto-play）设置——deck 级可选字段，旧 deck 没有该字段完全兼容。
 * 放映进入时用它初始化；HUD 临时调整不写库（要改默认值走编辑器「放映与页码」面板的整稿 PATCH）。
 */
export interface DeckAutoPlay {
  /** 进入放映时是否默认开启自动放映（默认 false）。 */
  enabledByDefault?: boolean;
  /** 每页停留秒数（1–120，默认 5）。 */
  intervalSec?: number;
  /** 是否循环播放（true = 最后一页后回到第一页；false = 仅播一次，播完停止）。 */
  loop?: boolean;
}

/** 自动放映每页停留秒数的合法范围（HUD 自定义输入 1–120，超出钳制）。 */
export const MIN_AUTO_PLAY_INTERVAL = 1;
export const MAX_AUTO_PLAY_INTERVAL = 120;
export const DEFAULT_AUTO_PLAY_INTERVAL = 5;
/** HUD 下拉里的预设停留秒数（其余走「自定义」输入 1–120）。 */
export const AUTO_PLAY_INTERVAL_PRESETS = [3, 5, 10, 20] as const;

/** 页码起始编号范围（「编号起始」；默认 1）。 */
export const MIN_SLIDE_NUMBER_START = 1;
export const MAX_SLIDE_NUMBER_START = 999;

/**
 * Batch 12：母版页脚文本里的页码变量。渲染 / 导出时替换为当前页码；
 * 放映、打印 / 讲义、HTML 与 PPTX 导出都会替换，编辑器画布保留原文以便继续编辑。
 */
export const PAGE_NUMBER_TOKEN = "{page}";
/** Batch 4：一个表格最多 120 个合并区域。 */
export const MAX_TABLE_MERGES = 120;
/**
 * 单张图片 data URL 的字符上限。PPTX 导入允许单图 1.5MB（base64 后约 2.0MB 字符），
 * 因此这里必须比 600KB 的旧限制宽：1.5MB 图片 base64 约 2_097_152 字符 + 前缀。
 */
export const MAX_IMAGE_SRC = 2_200_000;
export const MAX_ELEMENT_Z = 10_000;
export const MAX_TEXT_CONTENT = 100_000;

// ------------------------------------------------- Batch 10：元素超链接 / 动作
/**
 * 元素级链接（Batch 10）：
 * - `{kind:"slide", slideId}` 跳转到同一份演示的另一页（slideId 必须真实存在）；
 * - `{kind:"url", url}` 打开外部网页（只接受 http(s)，≤2000 字符）。
 *
 * 上限：每页 ≤20 个带链接元素、全 deck ≤200 个；超限的链接在宽松规范化时被丢弃，
 * 显式写入（元素 PATCH / 新增）则返回中文 400。旧 deck 没有 `link` 字段完全兼容。
 */
export const MAX_LINKED_ELEMENTS_PER_SLIDE = 20;
export const MAX_LINKS_PER_DECK = 200;
export const MAX_LINK_URL = 2_000;

export interface ElementSlideLink {
  kind: "slide";
  slideId: string;
}

export interface ElementUrlLink {
  kind: "url";
  url: string;
}

export type ElementLink = ElementSlideLink | ElementUrlLink;

/**
 * 母版占位符角色（Batch 10）：`title` 标题、`body` 正文、`footer` 页脚（仅数据模型保留，
 * 新建页 / 切换版式只自动生成 title + body；footer 供后续版本与 PPTX 导入的页脚占位符使用）。
 */
export const PLACEHOLDER_ROLES = ["title", "body", "footer"] as const;
export type PlaceholderRole = (typeof PLACEHOLDER_ROLES)[number];

/** 新建页 / 切换版式时自动创建的元素角色（footer 暂不自动创建）。 */
export const CREATED_PLACEHOLDER_ROLES = ["title", "body"] as const;

export const PLACEHOLDER_ROLE_LABELS: Readonly<Record<PlaceholderRole, string>> = {
  title: "标题占位符",
  body: "正文占位符",
  footer: "页脚占位符",
};

/** 占位符框的上限（设计画布 960×540 px）：x 0–960、y 0–540、w 16–1920、h 16–1080。 */
export const MAX_PLACEHOLDER_X = CANVAS.width;
export const MAX_PLACEHOLDER_Y = CANVAS.height;
export const MIN_PLACEHOLDER_W = 16;
export const MAX_PLACEHOLDER_W = CANVAS.width * 2;
export const MIN_PLACEHOLDER_H = 16;
export const MAX_PLACEHOLDER_H = CANVAS.height * 2;

export const SLIDE_LAYOUTS = [
  "title",
  "title_content",
  "section",
  "two_column",
  "blank",
  "quote",
  "image_title",
  "comparison",
] as const;
export type SlideLayout = (typeof SLIDE_LAYOUTS)[number];

// ------------------------------------------------- Batch 15：自定义版式
/**
 * 自定义版式（Batch 15）：在 8 个内置版式之外，用户可以从某个内置版式（base）
 * **克隆样式与占位符**生成新版式，key 形如 `custom:<slug>`。一份演示最多
 * **20** 个自定义版式；旧 deck 没有 `customLayouts` 字段完全兼容。
 *
 * 数据模型放在 `DeckContent.customLayouts`（而不是 `layouts` 里），因为一个自定义
 * 版式除了样式还需要 `name` / `base` 两个元信息；`Slide.layout` 可以是内置 id
 * 或自定义 key。渲染 / 导出时通过 `layoutBaseOf()` 映射回 base 版式。
 *
 * 删除自定义版式时使用它的页面**回退到 base 版式**（`slide.layout = base`，
 * 占位符位置与样式随之切换，页面内容保留）。
 */
export const CUSTOM_LAYOUT_PREFIX = "custom:";
/** 一份演示最多 20 个自定义版式。 */
export const MAX_CUSTOM_LAYOUTS = 20;
/** 自定义版式名称上限（展示用，不参与 key）。 */
export const MAX_CUSTOM_LAYOUT_NAME = 40;
/** key 格式：`custom:` + 1–48 位小写字母 / 数字 / `_` / `-`。 */
export const CUSTOM_LAYOUT_KEY_PATTERN = /^custom:[a-z0-9][a-z0-9_-]{0,47}$/;

/** 自定义版式的 slide.layout 取值（`custom:<slug>`）。 */
export type CustomLayoutId = `custom:${string}`;
/** 幻灯片版式 id：8 个内置版式 + 自定义版式。 */
export type SlideLayoutId = SlideLayout | CustomLayoutId;

/** 自定义版式样式补丁允许的字段（背景 / 强调色继承 base 版式，不在自定义版式里覆盖）。 */
export const CUSTOM_LAYOUT_STYLE_KEYS = ["titleStyle", "bodyStyle", "placeholders", "footerText"] as const;

/**
 * 页面切换效果（Round 6 扩展）：push（推入）/ wipe（擦除）/ cover（覆盖）。
 * 切换效果只在 HTML 导出中真实播放；PPTX 仍只保留数据（pptxgenjs 无 transition API）。
 */
export const SLIDE_TRANSITIONS = ["none", "fade", "slide", "zoom", "push", "wipe", "cover"] as const;
export type SlideTransition = (typeof SLIDE_TRANSITIONS)[number];

/**
 * 元素动画（Round 6 扩展）：进入 / 强调 / 退出三组。
 *
 * 一页内先播完所有「进入」动画，再播「强调」，最后播「退出」——同组内按 `order`
 * 升序，`start = 上一项结束 + delayMs`，`durationMs` 为时长。这样「进场 → 强调 →
 * 退场」的语义与飞书/PowerPoint 的动画窗格一致，退出动画会保持最终隐藏状态。
 *
 * Batch 14 新增 `startMode`（「之后 / 同时」）：`after`（默认，旧 deck 兼容）=
 * 上一项**结束** + delayMs；`with` = 上一项**开始** + delayMs（与上一动画同时开始，
 * 可重叠播放）。每个分组的第一项没有前序动画，固定从分组起点 + delayMs 开始，
 * 因此「同时」只在同组内生效、不会跨越进入 → 强调 → 退出 的分组屏障。
 *
 * 组合元素只对整个组合生效：组内子元素的 animation 在规范化时会被剥离，
 * 因此放映/预览/HTML 导出都只需要处理顶层元素。
 */
export const ENTRANCE_ANIMATION_TYPES = ["fade", "slideIn", "zoomIn", "flyIn"] as const;
export const EMPHASIS_ANIMATION_TYPES = ["pulse", "grow", "turn", "color"] as const;
export const EXIT_ANIMATION_TYPES = ["exitFade", "exitSlide", "exitZoom"] as const;
export const ANIMATION_TYPES = [
  ...ENTRANCE_ANIMATION_TYPES,
  ...EMPHASIS_ANIMATION_TYPES,
  ...EXIT_ANIMATION_TYPES,
] as const;
export type AnimationType = (typeof ANIMATION_TYPES)[number];

/** 动画语义分组：进入 → 强调 → 退出（播放计划按此顺序分组）。 */
export const ANIMATION_GROUPS = ["enter", "emphasis", "exit"] as const;
export type AnimationGroup = (typeof ANIMATION_GROUPS)[number];

const ENTRANCE_SET: readonly string[] = ENTRANCE_ANIMATION_TYPES;
const EMPHASIS_SET: readonly string[] = EMPHASIS_ANIMATION_TYPES;
const EXIT_SET: readonly string[] = EXIT_ANIMATION_TYPES;

export function animationGroupOf(type: AnimationType): AnimationGroup {
  if (ENTRANCE_SET.includes(type)) return "enter";
  if (EMPHASIS_SET.includes(type)) return "emphasis";
  return "exit";
}

/** 带方向语义的动画类型（进入的滑入/飞入、退出的滑出）。 */
export const DIRECTIONAL_ANIMATION_TYPES = ["slideIn", "flyIn", "exitSlide"] as const;

export function isDirectionalAnimation(type: AnimationType): boolean {
  return (DIRECTIONAL_ANIMATION_TYPES as readonly string[]).includes(type);
}

export const ANIMATION_DIRECTIONS = ["left", "right", "up", "down"] as const;
export type AnimationDirection = (typeof ANIMATION_DIRECTIONS)[number];

export const MIN_ANIMATION_DURATION = 100;
export const MAX_ANIMATION_DURATION = 5_000;
export const MIN_ANIMATION_DELAY = 0;
export const MAX_ANIMATION_DELAY = 10_000;
export const MIN_ANIMATION_ORDER = 0;
export const MAX_ANIMATION_ORDER = 200;
export const DEFAULT_ANIMATION_DURATION = 600;
export const DEFAULT_ANIMATION_DELAY = 0;
export const DEFAULT_ANIMATION_ORDER = 0;

/**
 * 动画起始方式（Batch 14）：
 * - `after`（默认）：等上一动画结束后再等 `delayMs` 开始（旧 deck 没有该字段 = after）；
 * - `with`：与上一动画**同时**开始，`start = 上一动画开始时间 + delayMs`。
 */
export const ANIMATION_START_MODES = ["after", "with"] as const;
export type AnimationStartMode = (typeof ANIMATION_START_MODES)[number];
export const DEFAULT_ANIMATION_START_MODE: AnimationStartMode = "after";

export interface ElementAnimation {
  type: AnimationType;
  /** 仅滑入 / 飞入 / 滑出使用方向；淡入 / 强调 / 其它退出动画不保存方向。 */
  direction?: AnimationDirection;
  durationMs: number;
  delayMs: number;
  order: number;
  /** Batch 14：`with` 与上一动画同时开始；缺省 / 归一化为 `after` 时不写该字段。 */
  startMode?: AnimationStartMode;
}

/** 带方向动画未指定方向时的默认方向（进入从左/从上，退出向右）。 */
export const DEFAULT_ANIMATION_DIRECTIONS: Readonly<Record<(typeof DIRECTIONAL_ANIMATION_TYPES)[number], AnimationDirection>> = {
  slideIn: "left",
  flyIn: "up",
  exitSlide: "right",
};

function animationTypeOf(value: unknown): AnimationType | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  return (ANIMATION_TYPES as readonly string[]).includes(text) ? (text as AnimationType) : undefined;
}

function animationFromRaw(type: AnimationType, raw: Json, fallbackOrder: number): ElementAnimation {
  const animation: ElementAnimation = {
    type,
    durationMs: intValue(raw.durationMs ?? raw.duration, DEFAULT_ANIMATION_DURATION, MIN_ANIMATION_DURATION, MAX_ANIMATION_DURATION),
    delayMs: intValue(raw.delayMs ?? raw.delay, DEFAULT_ANIMATION_DELAY, MIN_ANIMATION_DELAY, MAX_ANIMATION_DELAY),
    order: intValue(raw.order, fallbackOrder, MIN_ANIMATION_ORDER, MAX_ANIMATION_ORDER),
  };
  if (isDirectionalAnimation(type)) {
    animation.direction = pickEnum(
      raw.direction,
      ANIMATION_DIRECTIONS,
      DEFAULT_ANIMATION_DIRECTIONS[type as keyof typeof DEFAULT_ANIMATION_DIRECTIONS],
    );
  }
  // Batch 14：只有显式 `with` 才写字段（`after` / 缺失 / 垃圾值都视为默认，保持旧 JSON 干净）。
  if (pickEnum(raw.startMode, ANIMATION_START_MODES, DEFAULT_ANIMATION_START_MODE) === "with") {
    animation.startMode = "with";
  }
  return animation;
}

/**
 * 入场动画的**宽松规范化**（读取旧存档 / 整稿保存使用）：
 * - 缺失、null、false、未知类型 → undefined（等于没有动画，不把库写坏）
 * - 合法类型 + 时长/延迟/顺序越界 → 钳制到 100–5000 / 0–10000 / 0–200
 * - `order` 缺失时用 `fallbackOrder`（元素在数组中的位置）补齐
 */
export function normalizeAnimation(value: unknown, fallbackOrder = DEFAULT_ANIMATION_ORDER): ElementAnimation | undefined {
  if (value === null || value === undefined || value === false) return undefined;
  if (typeof value === "string") {
    const type = animationTypeOf(value);
    return type ? animationFromRaw(type, {}, fallbackOrder) : undefined;
  }
  if (!isRecord(value)) return undefined;
  const type = animationTypeOf(value.type);
  return type ? animationFromRaw(type, value, fallbackOrder) : undefined;
}

/**
 * 入场动画的**严格校验**（PATCH / 专用端点使用，错误由调用方转成中文 400）：
 * - 返回 `null`：显式清除动画（null / false / "none" / ""）
 * - 返回 `ElementAnimation`：合法（缺省值补齐；数值越界按模型钳制）
 * - 返回 `undefined`：非法输入（未知类型 / 非数字时长 / 非法方向 / 字符串以外的类型）
 */
export function validateAnimation(
  value: unknown,
  fallbackOrder = DEFAULT_ANIMATION_ORDER,
): ElementAnimation | null | undefined {
  if (value === null || value === false) return null;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text || text === "none" || text === "无") return null;
    const type = animationTypeOf(text);
    return type ? animationFromRaw(type, {}, fallbackOrder) : undefined;
  }
  if (!isRecord(value)) return undefined;
  const rawType = value.type;
  if (rawType !== undefined && !animationTypeOf(rawType)) return undefined;
  const type = animationTypeOf(rawType) ?? "fade";
  for (const key of ["durationMs", "duration", "delayMs", "delay", "order"] as const) {
    if (value[key] !== undefined && value[key] !== null && value[key] !== "") {
      if (!Number.isFinite(Number(value[key]))) return undefined;
    }
  }
  if (value.direction !== undefined && value.direction !== null && value.direction !== "") {
    if (!(ANIMATION_DIRECTIONS as readonly unknown[]).includes(value.direction)) return undefined;
  }
  if (value.startMode !== undefined && value.startMode !== null && value.startMode !== "") {
    if (!(ANIMATION_START_MODES as readonly unknown[]).includes(value.startMode)) return undefined;
  }
  return animationFromRaw(type, value, fallbackOrder);
}

/** 动画的简短中文摘要（工具返回 / 属性面板 / 徽标 title 共用）。 */
export function animationSummary(animation: ElementAnimation | undefined | null): string {
  if (!animation) return "无动画";
  const labels: Record<AnimationType, string> = {
    fade: "淡入",
    slideIn: "滑入",
    zoomIn: "缩放进入",
    flyIn: "飞入",
    pulse: "脉冲强调",
    grow: "放大强调",
    turn: "旋转强调",
    color: "变色强调",
    exitFade: "淡出",
    exitSlide: "滑出",
    exitZoom: "缩放退出",
  };
  const directions: Record<AnimationDirection, string> = { left: "从左", right: "从右", up: "从上", down: "从下" };
  const group = animationGroupOf(animation.type);
  const groupLabels: Record<AnimationGroup, string> = { enter: "", emphasis: "强调·", exit: "退出·" };
  const direction = animation.direction ? `（${directions[animation.direction]}）` : "";
  const delay = animation.delayMs > 0 ? `，延迟 ${animation.delayMs}ms` : "";
  const start = animation.startMode === "with" ? "，与上一动画同时" : "";
  return `${groupLabels[group]}${labels[animation.type]}${direction}，${animation.durationMs}ms${delay}${start}，顺序 ${animation.order}`;
}

/**
 * 同一页内下一个可用的动画顺序号（max(已有 order)+1，封顶 200）。
 * 显式设置动画但没传 order 时用它补齐。
 */
export function nextAnimationOrder(elements: SlideElement[], exceptId?: string): number {
  let next = 0;
  for (const element of elements) {
    if (element.id === exceptId || !element.animation) continue;
    next = Math.max(next, element.animation.order + 1);
  }
  return Math.min(MAX_ANIMATION_ORDER, next);
}

/** 分组播放顺序：进入（0）→ 强调（1）→ 退出（2）。 */
export const SERVER_ANIMATION_GROUP_RANK: Readonly<Record<AnimationGroup, number>> = { enter: 0, emphasis: 1, exit: 2 };

/** 一页动画时间轴上的一个步骤（Batch 14：支持「之后 / 同时」混排）。 */
export interface AnimationPlaybackStep {
  elementId: string;
  type: AnimationType;
  direction?: AnimationDirection;
  group: AnimationGroup;
  order: number;
  /** `with` = 与上一动画同时开始；`after` = 上一动画结束后开始。 */
  startMode: AnimationStartMode;
  delayMs: number;
  durationMs: number;
  /** 相对「该页开始播放」的起始时间（已按 startMode 计算）。 */
  startMs: number;
  endMs: number;
}

export interface AnimationPlaybackPlan {
  steps: AnimationPlaybackStep[];
  /** 整页动画播放完毕所需总时长；没有动画时为 0。 */
  totalMs: number;
}

/**
 * 一页的动画播放计划（Batch 14 起服务端唯一实现：HTML 导出 / PPTX timing / 测试共用）。
 *
 * 语义（与前端 `web/src/apps/office/slides/animation.ts` 的 `playbackPlan` 完全一致）：
 * - 先按语义分组（进入 → 强调 → 退出），组内按 `order` 升序（同 order 再按 z、数组顺序）；
 * - 每个分组的第一项从「上一组最晚结束时间 + delayMs」开始（分组屏障；
 *   `startMode:"with"` 对首项无效）；
 * - 其余项：`startMode:"after"` → `紧邻上一项结束 + delayMs`（与 PowerPoint「上一动画之后」
 *   一致）；`startMode:"with"` → `紧邻上一项开始 + delayMs`；
 * - `endMs = startMs + durationMs`，整页总时长 = 各组最晚结束时间。
 */
export function animationPlaybackPlan(elements: SlideElement[]): AnimationPlaybackPlan {
  const animated = elements
    .map((element, index) => ({ element, index }))
    .filter((entry): entry is { element: SlideElement & { animation: ElementAnimation }; index: number } =>
      Boolean(entry.element.animation),
    )
    .sort(
      (a, b) =>
        SERVER_ANIMATION_GROUP_RANK[animationGroupOf(a.element.animation.type)] -
          SERVER_ANIMATION_GROUP_RANK[animationGroupOf(b.element.animation.type)] ||
        a.element.animation.order - b.element.animation.order ||
        a.element.z - b.element.z ||
        a.index - b.index,
    );
  const steps: AnimationPlaybackStep[] = [];
  let currentGroup: AnimationGroup | null = null;
  /** 当前分组起点（上一组最晚结束时间；第一组为 0）。 */
  let groupStart = 0;
  /** 当前分组内已出现的最晚结束时间。 */
  let groupMaxEnd = 0;
  /** 紧邻前一项的开始 / 结束时间（同组内有效；跨组重置）。 */
  let previousStart: number | null = null;
  let previousEnd = 0;
  for (const entry of animated) {
    const animation = entry.element.animation;
    const group = animationGroupOf(animation.type);
    if (group !== currentGroup) {
      groupStart = groupMaxEnd;
      currentGroup = group;
      previousStart = null;
      previousEnd = groupStart;
    }
    const startMs: number =
      animation.startMode === "with" && previousStart !== null
        ? previousStart + animation.delayMs
        : previousEnd + animation.delayMs;
    const endMs = startMs + animation.durationMs;
    steps.push({
      elementId: entry.element.id,
      type: animation.type,
      ...(animation.direction ? { direction: animation.direction } : {}),
      group,
      order: animation.order,
      startMode: animation.startMode === "with" ? "with" : "after",
      delayMs: animation.delayMs,
      durationMs: animation.durationMs,
      startMs,
      endMs,
    });
    previousStart = startMs;
    previousEnd = endMs;
    groupMaxEnd = Math.max(groupMaxEnd, endMs);
  }
  return { steps, totalMs: steps.length ? groupMaxEnd : 0 };
}

export const ELEMENT_TYPES = ["text", "image", "shape", "table", "chart", "group"] as const;
export type SlideElementType = (typeof ELEMENT_TYPES)[number];

/**
 * 形状库（Batch 2 / Round 7）：从 6 种基础形状扩充到 **32 种**，覆盖飞书演示的
 * 基础形状、箭头、星形/装饰与流程图形状。枚举值同时作为 deck JSON 的存储值与
 * 前端/导出映射的键；旧 deck 里的 rect/roundRect/ellipse/triangle/line/arrow
 * 仍原样有效（`arrow` 是右箭头，保持历史语义）。
 */
export const SHAPE_KINDS = [
  // 基础
  "rect",
  "roundRect",
  "ellipse",
  "triangle",
  "rightTriangle",
  "diamond",
  "parallelogram",
  "trapezoid",
  "pentagon",
  "hexagon",
  "octagon",
  // 星形 / 装饰
  "star5",
  "star6",
  "star8",
  "heart",
  "cloud",
  "plus",
  "minus",
  "donut",
  // 箭头
  "line",
  "arrow",
  "leftArrow",
  "upArrow",
  "downArrow",
  "doubleArrow",
  "chevron",
  // 流程图
  "flowProcess",
  "flowDecision",
  "flowData",
  "flowTerminator",
  "flowDocument",
  "flowPredefined",
] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];

/** 形状选择器分组（服务端 `/themes` 与前端分组网格共用同一份 id 顺序）。 */
export const SHAPE_GROUPS: ReadonlyArray<{ id: string; label: string; shapes: readonly ShapeKind[] }> = [
  {
    id: "basic",
    label: "基础",
    shapes: ["rect", "roundRect", "ellipse", "triangle", "rightTriangle", "diamond", "parallelogram", "trapezoid", "pentagon", "hexagon", "octagon"],
  },
  { id: "decor", label: "星形与装饰", shapes: ["star5", "star6", "star8", "heart", "cloud", "plus", "minus", "donut"] },
  { id: "arrow", label: "箭头", shapes: ["line", "arrow", "leftArrow", "upArrow", "downArrow", "doubleArrow", "chevron"] },
  {
    id: "flow",
    label: "流程图",
    shapes: ["flowProcess", "flowDecision", "flowData", "flowTerminator", "flowDocument", "flowPredefined"],
  },
];

/** 形状的中文名（属性面板 / 形状选择器 / 工具输出共用）。 */
export const SHAPE_LABELS: Readonly<Record<ShapeKind, string>> = {
  rect: "矩形",
  roundRect: "圆角矩形",
  ellipse: "椭圆",
  triangle: "三角形",
  rightTriangle: "直角三角形",
  diamond: "菱形",
  parallelogram: "平行四边形",
  trapezoid: "梯形",
  pentagon: "五边形",
  hexagon: "六边形",
  octagon: "八边形",
  star5: "五角星",
  star6: "六角星",
  star8: "八角星",
  heart: "心形",
  cloud: "云",
  plus: "加号",
  minus: "减号",
  donut: "圆环",
  line: "线条",
  arrow: "右箭头",
  leftArrow: "左箭头",
  upArrow: "上箭头",
  downArrow: "下箭头",
  doubleArrow: "双向箭头",
  chevron: "V 形箭头",
  flowProcess: "流程-处理",
  flowDecision: "流程-判断",
  flowData: "流程-数据",
  flowTerminator: "流程-开始/结束",
  flowDocument: "流程-文档",
  flowPredefined: "流程-预定义",
};

/**
 * 旧版本 / 外部 OOXML 常见的形状别名 → 本应用形状。
 * - 旧导出只有 `arrow`（右箭头），PowerPoint 的 rightArrow 继续映射到 `arrow`；
 * - `star` 是五角星的简写；
 * - mathPlus/mathMinus/rtTriangle 等是 OOXML `a:prstGeom prst` 的写法。
 */
export const SHAPE_ALIASES: Readonly<Record<string, ShapeKind>> = {
  rightArrow: "arrow",
  leftRightArrow: "doubleArrow",
  upDownArrow: "doubleArrow",
  rtTriangle: "rightTriangle",
  mathPlus: "plus",
  mathMinus: "minus",
  cross: "plus",
  star: "star5",
  star4: "star5",
  circle: "ellipse",
  straightConnector1: "line",
  straightConnector2: "line",
  straightConnector3: "line",
  bentConnector2: "line",
  bentConnector3: "line",
  flowChartProcess: "flowProcess",
  flowChartAlternateProcess: "flowProcess",
  flowChartDecision: "flowDecision",
  flowChartInputOutput: "flowData",
  flowChartTerminator: "flowTerminator",
  flowChartDocument: "flowDocument",
  flowChartPredefinedProcess: "flowPredefined",
};

/** 形状规范化：合法值原样返回，别名归一，其它一律回退 `rect`（不会把库写坏）。 */
export function normalizeShapeKind(value: unknown): ShapeKind {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return "rect";
  if ((SHAPE_KINDS as readonly string[]).includes(text)) return text as ShapeKind;
  return SHAPE_ALIASES[text] ?? "rect";
}

/**
 * 图表类型（Batch 2）：在柱/折线/饼/面积基础上新增散点图、雷达图与组合图
 * （柱 + 线）。PPTX 导出时 scatter/radar 有原生图表类型，combo 降级为柱状图
 * 并在导出警告中说明（见 docs/office-suite/slides.md）。
 */
export const CHART_TYPES = ["bar", "line", "pie", "area", "scatter", "radar", "combo"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export const CHART_TYPE_LABELS: Readonly<Record<ChartType, string>> = {
  bar: "柱状图",
  line: "折线图",
  pie: "饼图",
  area: "面积图",
  scatter: "散点图",
  radar: "雷达图",
  combo: "组合图（柱+线）",
};

export type TextAlign = "left" | "center" | "right";
export type VerticalAlign = "top" | "middle" | "bottom";

export interface DeckTheme {
  name: string;
  background: string;
  textColor: string;
  accent: string;
  accent2: string;
  fontFamily: string;
  surface: string;
}

export interface DeckSize {
  width: number;
  height: number;
}

export interface TextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  size?: number;
  font?: string;
  link?: string;
}

export interface TextParagraph {
  runs: TextRun[];
  align?: TextAlign;
  level?: number;
  bullet?: boolean;
  spaceBefore?: number;
  spaceAfter?: number;
  lineHeight?: number;
}

export interface SlideBackground {
  type: "color" | "gradient" | "image";
  value: string;
}

// ------------------------------------------------- 母版 / 布局默认样式（Round 6）

/**
 * 布局（母版）级默认样式：按版式 id 存的「背景 + 标题/正文文字样式 + 强调色」。
 *
 * - 新建或切换版式的幻灯片从这里继承默认值；幻灯片/元素上的显式属性优先；
 * - 背景是**渲染期默认值**：页面没有自己的 `background` 时使用布局背景，
 *   PPTX / HTML 导出会把布局背景真正写到每一页上；
 * - 未设置的版式不产生条目（旧 deck 没有 `layouts` 字段，完全兼容）。
 */
export interface LayoutTitleStyle {
  fontSize?: number;
  color?: string;
  bold?: boolean;
  align?: TextAlign;
}

export interface LayoutBodyStyle {
  fontSize?: number;
  color?: string;
  align?: TextAlign;
  lineHeight?: number;
}

export interface SlideLayoutStyle {
  background?: SlideBackground;
  titleStyle?: LayoutTitleStyle;
  bodyStyle?: LayoutBodyStyle;
  accentColor?: string;
  /** Batch 10：每个版式的母版占位符位置尺寸（可选；缺省用内置默认占位符）。 */
  placeholders?: SlideLayoutPlaceholders;
  /**
   * Batch 11：母版页脚文本。配置后新建该版式的页面会自动创建 `placeholder:"footer"`
   * 文本元素（位置取 `placeholders.footer`，缺省用内置默认页脚框）；空串 = 不创建页脚。
   */
  footerText?: string;
}

export type DeckLayouts = Partial<Record<SlideLayout, SlideLayoutStyle>>;

/** 占位符文字样式（覆盖在标题/正文样式之上的可选微调）。 */
export interface LayoutPlaceholderTextStyle {
  fontSize?: number;
  color?: string;
  bold?: boolean;
  align?: TextAlign;
  lineHeight?: number;
}

/**
 * Batch 10：一个母版占位符 = 位置尺寸（**960×540 设计画布像素**，导出/应用时按当前
 * 画布尺寸等比缩放）+ 可选文字样式覆盖。坐标与宽高在规范化时钳制到设计画布范围。
 */
export interface LayoutPlaceholder {
  x: number;
  y: number;
  w: number;
  h: number;
  textStyle?: LayoutPlaceholderTextStyle;
}

export interface SlideLayoutPlaceholders {
  title?: LayoutPlaceholder;
  body?: LayoutPlaceholder;
  footer?: LayoutPlaceholder;
}

/**
 * Batch 15：一个自定义版式。`base` 必须是 8 个内置版式之一；`titleStyle` /
 * `bodyStyle` / `placeholders` / `footerText` 缺省时继承 base 版式的布局样式
 * （创建时会把 base 当前样式克隆进来，之后可独立编辑）。
 * 背景 / 强调色不在自定义版式里单独覆盖：它们始终来自 base 版式的布局样式。
 */
export interface DeckCustomLayout {
  /** 展示名（1–40 字）。 */
  name: string;
  /** 基础版式（必须是 8 个内置版式之一）。 */
  base: SlideLayout;
  titleStyle?: LayoutTitleStyle;
  bodyStyle?: LayoutBodyStyle;
  placeholders?: SlideLayoutPlaceholders;
  footerText?: string;
}

/** 自定义版式表：key 为 `custom:<slug>`，最多 20 个。 */
export type DeckCustomLayouts = Record<string, DeckCustomLayout>;

/**
 * 内置默认占位符（标题/正文），几何与版式引擎生成的标题/正文文本框完全一致，
 * 因此「标记为占位符」不会改变任何已有页面的视觉；配置了 `layouts[layout].placeholders`
 * 时按字段覆盖。坐标是 960×540 设计画布像素。
 */
export const DEFAULT_LAYOUT_PLACEHOLDERS: Readonly<
  Record<SlideLayout, { title: LayoutPlaceholder; body: LayoutPlaceholder }>
> = {
  title: {
    title: { x: 96, y: 196, w: 768, h: 150 },
    body: { x: 96, y: 350, w: 768, h: 96 },
  },
  title_content: {
    title: { x: 72, y: 48, w: 816, h: 80 },
    body: { x: 72, y: 168, w: 816, h: 320 },
  },
  section: {
    title: { x: 112, y: 190, w: 760, h: 120 },
    body: { x: 112, y: 322, w: 760, h: 96 },
  },
  two_column: {
    title: { x: 72, y: 48, w: 816, h: 80 },
    body: { x: 72, y: 168, w: 384, h: 324 },
  },
  blank: {
    title: { x: 72, y: 48, w: 816, h: 80 },
    body: { x: 72, y: 168, w: 816, h: 320 },
  },
  quote: {
    title: { x: 136, y: 140, w: 720, h: 220 },
    body: { x: 136, y: 382, w: 720, h: 64 },
  },
  image_title: {
    title: { x: 72, y: 112, w: 432, h: 160 },
    body: { x: 72, y: 300, w: 432, h: 180 },
  },
  comparison: {
    title: { x: 72, y: 44, w: 816, h: 76 },
    body: { x: 96, y: 224, w: 336, h: 228 },
  },
};

/**
 * Batch 11：内置默认页脚占位符（960×540 设计画布 px）。8 个版式共用同一个页脚框：
 * 页脚不要压住正文，因此固定在底部安全区内；布局显式配置 `placeholders.footer` 时覆盖。
 * 注意：`DEFAULT_LAYOUT_PLACEHOLDERS` 仍只含 title/body（Batch 10 契约不变，footer 只在
 * 配置了 `footerText` 或 `placeholders.footer` 时才出现）。
 */
export const DEFAULT_FOOTER_PLACEHOLDER: Readonly<LayoutPlaceholder> = { x: 72, y: 492, w: 816, h: 32 };

/** 布局样式里允许出现的字段（服务层用于识别「没有可更新字段」的请求）。 */
export const LAYOUT_STYLE_KEYS = ["background", "titleStyle", "bodyStyle", "accentColor", "placeholders", "footerText"] as const;


export interface ImageCrop {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** 图片蒙版：矩形 / 圆角 / 圆形（前端 clip-path / border-radius，PPTX 圆形用椭圆近似）。 */
export const IMAGE_MASKS = ["rect", "rounded", "circle"] as const;
export type ImageMask = (typeof IMAGE_MASKS)[number];

/** 裁剪四边百分比上限；任一侧钳制到 0–90，且左右/上下合计最多 90（至少保留 10% 可见）。 */
export const MAX_IMAGE_CROP = 90;

export interface ElementBase {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  z: number;
  /** Round 4：入场动画；仅顶层元素生效（组合子元素不单独动画）。 */
  animation?: ElementAnimation;
  /**
   * Batch 10：母版占位符标记（只有顶层文本元素可带）。带标记的元素在整稿规范化时
   * 会重新继承布局 titleStyle / bodyStyle 与本版式占位符位置；用户显式改样式后
   * 由编辑器移除标记（解除继承）。删除占位符元素不会在读取时自动重建。
   */
  placeholder?: PlaceholderRole;
  /** Batch 10：元素级超链接 / 动作（跳转到某页或打开网址）；组合子元素上的链接被剥离。 */
  link?: ElementLink;
  /**
   * Batch 13：元素锁定（仅编辑保护）。锁定后画布不可拖动/缩放/旋转/删除/双击编辑，
   * 属性面板修改项禁用（可解锁）；放映 / 打印 / HTML / PPTX 导出完全不受影响。
   * 旧 deck 没有该字段完全兼容（缺省 = 未锁定）；复制页 / 复制元素 / 复制整稿保留锁定。
   */
  locked?: boolean;
}

/** 元素是否已锁定（宽松：只有显式 true 算锁定，旧 deck / 垃圾值视为未锁定）。 */
export function isElementLocked(element: { locked?: unknown } | null | undefined): boolean {
  return element?.locked === true;
}

export interface TextElement extends ElementBase {
  type: "text";
  paragraphs: TextParagraph[];
  style?: { fill?: string; padding?: number; valign?: VerticalAlign };
}

export interface ImageElement extends ElementBase {
  type: "image";
  src: string;
  fit: "cover" | "contain";
  radius: number;
  opacity: number;
  /** Round 6：四边裁剪百分比（相对图片显示区域；缺失 = 不裁剪）。 */
  crop?: ImageCrop;
  /** Round 6：蒙版形状，默认 rect。 */
  mask: ImageMask;
}

export interface ShapeElement extends ElementBase {
  type: "shape";
  shape: ShapeKind;
  fill?: string;
  stroke?: string;
  strokeWidth: number;
  radius: number;
  /** v1.0.5 对标飞书演示：形状内嵌文本（稀疏存储，缺省不写字段）。 */
  text?: string;
  textColor?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  align?: TextAlign;
}

export interface TableElement extends ElementBase {
  type: "table";
  rows: string[][];
  header: boolean;
  colWidths?: number[];
  /** Batch 4：合并单元格（锚点左上角的 r/c、跨行 rowspan、跨列 colspan）。 */
  merges?: TableMerge[];
  style?: {
    fontSize?: number;
    headerBg?: string;
    borderColor?: string;
    /** Batch 2：单元格水平对齐（body 单元格；表头跟随文字对齐）。 */
    align?: TextAlign;
    /** Batch 2：body 单元格背景色（表头仍用 headerBg）。 */
    cellBg?: string;
  };
}

/**
 * 表格合并单元格（Batch 4）。`r`/`c` 是锚点单元格（从 0 开始），
 * `rowspan`/`colspan` ≥ 1 且至少一个 > 1；区域必须在 rows×cols 内且彼此不重叠。
 */
export interface TableMerge {
  r: number;
  c: number;
  rowspan: number;
  colspan: number;
}

export interface ChartSeries {
  name: string;
  values: number[];
  color?: string;
}

export interface ChartElement extends ElementBase {
  type: "chart";
  chartType: ChartType;
  data: { labels: string[]; series: ChartSeries[] };
  title?: string;
  /** Batch 2 图表配置：是否显示图例（缺省 = 多系列自动显示）。 */
  legend?: boolean;
  /** Batch 2 图表配置：是否在数据点上显示数值标签。 */
  dataLabels?: boolean;
  /** Batch 2 图表配置：调色板（按系列顺序覆盖 color / 主题色）。 */
  colors?: string[];
  /** Batch 2 图表配置：X 轴标题。 */
  xAxisTitle?: string;
  /** Batch 2 图表配置：Y 轴标题。 */
  yAxisTitle?: string;
}

/**
 * 组合元素：自身也有 x/y/w/h（所有子元素的包围盒），子元素坐标仍是**绝对画布坐标**。
 * 移动/缩放组合时由服务层同步子元素，导出时展开为独立元素。
 */
export interface GroupElement extends ElementBase {
  type: "group";
  children: SlideElement[];
}

export type SlideElement = TextElement | ImageElement | ShapeElement | TableElement | ChartElement | GroupElement;
export type LeafSlideElement = Exclude<SlideElement, GroupElement>;

export interface Slide {
  id: string;
  /** 内置版式 id 或 `custom:<slug>` 自定义版式 key（Batch 15）。 */
  layout: SlideLayoutId;
  background?: SlideBackground;
  notes: string;
  transition: SlideTransition;
  /**
   * Batch 11：隐藏幻灯片（旧 deck 没有该字段完全兼容，缺省 = 显示）。
   * 隐藏页在编辑器里仍可编辑、可排序，但**放映 / 打印 / HTML 导出默认跳过**；
   * PPTX 导出写 `<p:sld show="0">`（PowerPoint 里同样是隐藏页）。
   */
  hidden?: boolean;
  elements: SlideElement[];
}

/**
 * 幻灯片分节（Batch 4）：演示级的分组元数据，不新增表、只存在 deck JSON 里。
 * `slideIds` 是节内页 id（按 deck 页序保存）；不属于任何节的页视为「默认节」。
 */
export interface DeckSection {
  id: string;
  name: string;
  /** 节内页 id，按 deck 页序保存；每页最多属于一个节。 */
  slideIds: string[];
}

export interface DeckContent {
  schema: typeof SLIDES_SCHEMA;
  size: DeckSize;
  theme: DeckTheme;
  /** Round 6：按版式 id 的母版默认样式；未设置时为 undefined（旧 deck 兼容）。 */
  layouts?: DeckLayouts;
  /** Batch 15：自定义版式（最多 20 个；旧 deck 没有该字段完全兼容）。 */
  customLayouts?: DeckCustomLayouts;
  /** Batch 4：幻灯片分节；旧 deck 没有该字段完全兼容。 */
  sections?: DeckSection[];
  /** Batch 12：是否显示幻灯片编号（默认 false，旧 deck 兼容）。 */
  showSlideNumbers?: boolean;
  /** Batch 12：页码起始编号（1–999，默认 1）。 */
  slideNumberStart?: number;
  /** Batch 12：自动放映默认设置（旧 deck 没有该字段完全兼容）。 */
  autoPlay?: DeckAutoPlay;
  slides: Slide[];
}

export const DEFAULT_SIZE: DeckSize = { width: CANVAS.width, height: CANVAS.height };

/** 晴空主题是默认主题；layouts.ts 的六套内置主题都从这里派生。 */
export const DEFAULT_THEME: DeckTheme = {
  name: "晴空",
  background: "#eef4fb",
  textColor: "#0f2740",
  accent: "#2f7cf6",
  accent2: "#7cc4ff",
  fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif',
  surface: "#ffffff",
};

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown): Json {
  return isRecord(value) ? value : {};
}

function bool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** 允许 #rgb/#rrggbb/#rrggbbaa、rgb()/rgba()/hsl()/hsla()、渐变、transparent 与常见颜色名。 */
export function cleanColor(value: unknown, fallback?: string): string | undefined {
  const text = rawText(value, 160).trim();
  if (!text) return fallback;
  if (
    /^#[0-9a-f]{3,8}$/i.test(text) ||
    /^(?:rgb|rgba|hsl|hsla)\([^)]*\)$/i.test(text) ||
    /^(?:linear|radial)-gradient\([^)]*\)$/i.test(text) ||
    text.toLowerCase() === "transparent" ||
    /^[a-z]{3,24}$/i.test(text)
  ) {
    return text;
  }
  return fallback;
}

/** 图片元素只接受 http(s) URL 或 data:image/*;base64（不落盘）。 */
export function normalizeImageSrc(value: unknown): string {
  const src = rawText(value, MAX_IMAGE_SRC).trim();
  if (!src) return "";
  if (/^data:image\/(?:png|jpe?g|gif|webp|svg\+xml);base64,[a-z0-9+/=\s]+$/i.test(src)) {
    return src.replace(/\s+/g, "");
  }
  if (/^https?:\/\/[^\s"'<>]+$/i.test(src)) return src;
  return "";
}

/**
 * 图片裁剪（Round 6）：四边百分比，每边 0–90；同时保证左右 / 上下合计 ≤ 90，
 * 即任意方向至少保留 10% 可见区域。四边都为 0（或非法/缺失）时不保存 crop 字段。
 */
export function normalizeImageCrop(value: unknown): ImageCrop | undefined {
  if (!isRecord(value)) return undefined;
  const clampSide = (side: unknown): number =>
    Math.round(numberValue(side, 0, 0, MAX_IMAGE_CROP) * 10) / 10;
  let left = clampSide(value.left);
  let right = clampSide(value.right);
  let top = clampSide(value.top);
  let bottom = clampSide(value.bottom);
  if (left + right > MAX_IMAGE_CROP) {
    const scale = MAX_IMAGE_CROP / (left + right);
    left = Math.round(left * scale * 10) / 10;
    right = Math.max(0, Math.round((MAX_IMAGE_CROP - left) * 10) / 10);
  }
  if (top + bottom > MAX_IMAGE_CROP) {
    const scale = MAX_IMAGE_CROP / (top + bottom);
    top = Math.round(top * scale * 10) / 10;
    bottom = Math.max(0, Math.round((MAX_IMAGE_CROP - top) * 10) / 10);
  }
  if (!left && !right && !top && !bottom) return undefined;
  return { top, right, bottom, left };
}

function cleanLink(value: unknown): string | undefined {
  const link = rawText(value, 600).trim();
  if (!link) return undefined;
  return /^(?:https?:\/\/|mailto:|#)/i.test(link) ? link : undefined;
}

export function normalizeTheme(value: unknown, fallback: DeckTheme = DEFAULT_THEME): DeckTheme {
  const raw = record(value);
  return {
    name: cleanText(raw.name, 40) || fallback.name,
    background: cleanColor(raw.background, fallback.background)!,
    textColor: cleanColor(raw.textColor, fallback.textColor)!,
    accent: cleanColor(raw.accent, fallback.accent)!,
    accent2: cleanColor(raw.accent2, fallback.accent2)!,
    fontFamily: rawText(raw.fontFamily, 160).trim() || fallback.fontFamily,
    surface: cleanColor(raw.surface, fallback.surface)!,
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 把任意输入解析成受支持的画布尺寸 id（"16:9" / "4:3" / "16:10"）。 */
export function resolveSizePreset(value: unknown): string | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return undefined;
  const preset = SIZE_PRESETS.find((item) => item.id === text || item.label === text);
  return preset?.id;
}

/**
 * 校验画布尺寸：合法返回取整后的尺寸，非法（缺失、越界、宽高比不合理）返回
 * undefined。正常存档读写走 `normalizeSize`（非法回退默认），`PATCH size` 等
 * 显式输入则用本函数给出中文错误。
 */
export function validateSize(value: unknown): DeckSize | undefined {
  const presetId = resolveSizePreset(value);
  if (presetId) {
    const preset = SIZE_PRESETS.find((item) => item.id === presetId)!;
    return { width: preset.width, height: preset.height };
  }
  const raw = record(value);
  const widthRaw = Number(raw.width);
  const heightRaw = Number(raw.height);
  if (!Number.isFinite(widthRaw) || !Number.isFinite(heightRaw)) return undefined;
  const width = Math.round(widthRaw);
  const height = Math.round(heightRaw);
  if (width < MIN_CANVAS_WIDTH || width > MAX_CANVAS_WIDTH) return undefined;
  if (height < MIN_CANVAS_HEIGHT || height > MAX_CANVAS_HEIGHT) return undefined;
  const aspect = width / height;
  if (!Number.isFinite(aspect) || aspect < MIN_CANVAS_ASPECT || aspect > MAX_CANVAS_ASPECT) return undefined;
  return { width, height };
}

/**
 * 画布尺寸规范化：合法尺寸原样保留（取整、限制在 480–1920 × 360–1200 且宽高比
 * 0.8–2.4），非法/缺失/旧数据一律回退默认 960×540。也接受预设 id 或中文标签
 * （"4:3" / "16:10"），便于 Agent 与旧调用方。
 */
export function normalizeSize(value: unknown): DeckSize {
  return validateSize(value) ?? { ...DEFAULT_SIZE };
}

/** 当前尺寸是否匹配某个内置预设（UI 用来决定 select 的选中项）。 */
export function matchSizePreset(size: DeckSize): string {
  const preset = SIZE_PRESETS.find((item) => item.width === size.width && item.height === size.height);
  return preset?.id ?? "custom";
}

export function normalizeBackground(value: unknown): SlideBackground | undefined {
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return undefined;
    // 字符串背景：渐变字符串自动识别为 gradient，其余按纯色处理。
    if (/^(?:linear|radial)-gradient\(/i.test(text)) {
      const gradient = cleanColor(text);
      return gradient ? { type: "gradient", value: gradient } : undefined;
    }
    const color = cleanColor(text);
    return color ? { type: "color", value: color } : undefined;
  }
  if (!isRecord(value)) return undefined;
  const type = pickEnum(value.type, ["color", "gradient", "image"] as const, "color");
  if (type === "image") {
    const src = normalizeImageSrc(value.value);
    return src ? { type, value: src } : undefined;
  }
  const color = cleanColor(value.value);
  return color ? { type, value: color } : undefined;
}

// ------------------------------------------------- 母版 / 布局样式规范化

function layoutTitleStyleOf(raw: Json): LayoutTitleStyle | undefined {
  const style: LayoutTitleStyle = {};
  if (raw.fontSize !== undefined && raw.fontSize !== null) {
    style.fontSize = numberValue(raw.fontSize, 30, 6, 200);
  }
  const color = cleanColor(raw.color);
  if (color) style.color = color;
  if (raw.bold !== undefined && raw.bold !== null) style.bold = raw.bold === true || raw.bold === "true" || raw.bold === 1;
  const align = pickEnum(raw.align, ["left", "center", "right"] as const, "" as TextAlign);
  if (align) style.align = align;
  return Object.keys(style).length ? style : undefined;
}

function layoutBodyStyleOf(raw: Json): LayoutBodyStyle | undefined {
  const style: LayoutBodyStyle = {};
  if (raw.fontSize !== undefined && raw.fontSize !== null) {
    style.fontSize = numberValue(raw.fontSize, 18, 6, 200);
  }
  const color = cleanColor(raw.color);
  if (color) style.color = color;
  const align = pickEnum(raw.align, ["left", "center", "right"] as const, "" as TextAlign);
  if (align) style.align = align;
  if (raw.lineHeight !== undefined && raw.lineHeight !== null) {
    style.lineHeight = numberValue(raw.lineHeight, 1.35, 0.6, 4);
  }
  return Object.keys(style).length ? style : undefined;
}

// ------------------------------------------------- Batch 10：占位符规范化 / 解析

function placeholderTextStyleOf(raw: Json): LayoutPlaceholderTextStyle | undefined {
  const style: LayoutPlaceholderTextStyle = {};
  if (raw.fontSize !== undefined && raw.fontSize !== null) {
    style.fontSize = numberValue(raw.fontSize, 20, 6, 200);
  }
  const color = cleanColor(raw.color);
  if (color) style.color = color;
  if (raw.bold !== undefined && raw.bold !== null) {
    style.bold = raw.bold === true || raw.bold === "true" || raw.bold === 1;
  }
  const align = pickEnum(raw.align, ["left", "center", "right"] as const, "" as TextAlign);
  if (align) style.align = align;
  if (raw.lineHeight !== undefined && raw.lineHeight !== null) {
    style.lineHeight = numberValue(raw.lineHeight, 1.35, 0.6, 4);
  }
  return Object.keys(style).length ? style : undefined;
}

/**
 * 宽松规范化一个占位符：坐标/宽高按设计画布钳制，缺失字段用 `fallback` 补齐
 * （没有 fallback 时视为非法，返回 undefined）。显式 PATCH 的严格校验在服务层完成。
 */
export function normalizeLayoutPlaceholder(value: unknown, fallback?: LayoutPlaceholder): LayoutPlaceholder | undefined {
  if (!isRecord(value)) return undefined;
  const hasAny =
    ["x", "y", "w", "h"].some((key) => value[key] !== undefined && value[key] !== null) ||
    fallback !== undefined;
  if (!hasAny) return undefined;
  const base = fallback ?? { x: 0, y: 0, w: CANVAS.width, h: CANVAS.height };
  const placeholder: LayoutPlaceholder = {
    x: Math.round(numberValue(value.x, base.x, 0, MAX_PLACEHOLDER_X)),
    y: Math.round(numberValue(value.y, base.y, 0, MAX_PLACEHOLDER_Y)),
    w: Math.round(numberValue(value.w, base.w, MIN_PLACEHOLDER_W, MAX_PLACEHOLDER_W)),
    h: Math.round(numberValue(value.h, base.h, MIN_PLACEHOLDER_H, MAX_PLACEHOLDER_H)),
  };
  const textStyle = placeholderTextStyleOf(isRecord(value.textStyle) ? value.textStyle : {});
  if (textStyle) placeholder.textStyle = textStyle;
  return placeholder;
}

/** 宽松规范化版式占位符表：未知角色丢弃、非法条目丢弃，空表返回 undefined。 */
export function normalizeLayoutPlaceholders(
  value: unknown,
  layout?: SlideLayoutId,
  customLayouts?: DeckCustomLayouts,
): SlideLayoutPlaceholders | undefined {
  if (!isRecord(value)) return undefined;
  const defaults = layout ? DEFAULT_LAYOUT_PLACEHOLDERS[layoutBaseOf(customLayouts, layout)] : undefined;
  const placeholders: SlideLayoutPlaceholders = {};
  for (const role of PLACEHOLDER_ROLES) {
    const fallback = defaults?.[role as "title" | "body"];
    const normalized = normalizeLayoutPlaceholder(value[role], fallback);
    if (normalized) placeholders[role] = normalized;
  }
  return Object.keys(placeholders).length ? placeholders : undefined;
}

/**
 * 合并内置默认占位符与版式自定义占位符（title/body 一定存在，footer 可选）。
 * Batch 15：传入自定义版式 id 时按 `layoutBaseOf()` 找到 base 版式的内置默认占位符。
 */
export function effectiveLayoutPlaceholders(
  layout: SlideLayoutId,
  placeholders?: SlideLayoutPlaceholders,
  customLayouts?: DeckCustomLayouts,
): { title: LayoutPlaceholder; body: LayoutPlaceholder; footer?: LayoutPlaceholder } {
  const defaults = DEFAULT_LAYOUT_PLACEHOLDERS[layoutBaseOf(customLayouts, layout)];
  const plan: { title: LayoutPlaceholder; body: LayoutPlaceholder; footer?: LayoutPlaceholder } = {
    title: { ...(placeholders?.title ?? defaults.title) },
    body: { ...(placeholders?.body ?? defaults.body) },
  };
  if (placeholders?.footer) plan.footer = { ...placeholders.footer };
  return plan;
}

/** 设计画布（960×540）占位符框 → 当前画布像素（4:3 / 16:10 / 自定义尺寸等比缩放）。 */
export function scalePlaceholderBox(box: LayoutPlaceholder, size: DeckSize = DEFAULT_SIZE): Box {
  const sx = size.width / CANVAS.width;
  const sy = size.height / CANVAS.height;
  return {
    x: Math.round(box.x * sx),
    y: Math.round(box.y * sy),
    w: Math.round(box.w * sx),
    h: Math.round(box.h * sy),
  };
}

// ------------------------------------------------- Batch 10：元素超链接规范化

function normalizeSlideIdText(value: unknown): string {
  const text = cleanText(value, 64);
  return /^[A-Za-z0-9_-]{1,64}$/.test(text) ? text : "";
}

/** 宽松规范化元素链接（读旧档 / 整稿保存用）：非法返回 undefined，不把库写坏。 */
export function normalizeElementLink(value: unknown): ElementLink | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind === "slide") {
    const slideId = normalizeSlideIdText(value.slideId);
    return slideId ? { kind: "slide", slideId } : undefined;
  }
  if (value.kind === "url") {
    const url = rawText(value.url, MAX_LINK_URL).trim();
    return /^https?:\/\/[^\s"'<>]+$/i.test(url) ? { kind: "url", url } : undefined;
  }
  return undefined;
}

/**
 * 严格校验元素链接（元素 PATCH / 新增元素 / 工具使用）：返回中文错误信息；
 * 合法或未提供返回 undefined。`null` 表示显式清除（合法）。
 * 跳转型链接要求 slideId 在 `slides` 中存在。
 */
export function elementLinkError(value: unknown, slides: readonly Pick<Slide, "id">[]): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (!isRecord(value)) return "链接需要对象：{kind:\"slide\", slideId} 或 {kind:\"url\", url}，null 清除";
  if (value.kind === "slide") {
    const slideId = normalizeSlideIdText(value.slideId);
    if (!slideId) return "跳转链接的 slideId 无效（需要 1–64 位字母、数字、下划线或连字符）";
    if (!slides.some((slide) => slide.id === slideId)) return `链接目标幻灯片不存在：${slideId}`;
    return undefined;
  }
  if (value.kind === "url") {
    // 用原始字符串判断超长（避免先被 rawText 截断后误判为合法）。
    const rawUrl = typeof value.url === "string" ? value.url.trim() : "";
    if (!rawUrl) return "网址链接缺少 url";
    if (rawUrl.length > MAX_LINK_URL) return `网址最多 ${MAX_LINK_URL} 字符`;
    if (!/^https?:\/\/[^\s"'<>]+$/i.test(rawUrl)) return "网址链接只支持 http(s):// 开头的地址";
    return undefined;
  }
  return "链接 kind 只能是 slide 或 url";
}

/** 链接的中文摘要（属性面板 / 画布角标 title / 工具输出共用）。 */
export function linkSummary(link: ElementLink | undefined | null, slides?: readonly Pick<Slide, "id">[]): string {
  if (!link) return "无链接";
  if (link.kind === "url") return `打开网址：${link.url}`;
  if (slides) {
    const index = slides.findIndex((slide) => slide.id === link.slideId);
    if (index >= 0) return `跳转到第 ${index + 1} 页`;
  }
  return `跳转到幻灯片：${link.slideId}`;
}

/** 元素（含顶层组合）是否带链接。 */
export function hasElementLink(element: Pick<SlideElement, "link">): boolean {
  return Boolean(element.link);
}

/**
 * 整稿链接收紧（Batch 10 宽松规范化）：丢弃指向不存在页的跳转链接、非 http(s) 网址，
 * 并按「每页 ≤20 / 全 deck ≤200」裁剪（保持元素顺序，先到先得）。
 */
export function enforceDeckLinkLimits(deck: DeckContent): void {
  const slideIds = new Set(deck.slides.map((slide) => slide.id));
  let total = 0;
  for (const slide of deck.slides) {
    let perSlide = 0;
    for (const element of slide.elements) {
      const link = element.link;
      if (!link) continue;
      const valid =
        perSlide < MAX_LINKED_ELEMENTS_PER_SLIDE &&
        total < MAX_LINKS_PER_DECK &&
        (link.kind === "url" ? normalizeElementLink(link) !== undefined : slideIds.has(link.slideId));
      if (!valid) {
        delete element.link;
        continue;
      }
      perSlide += 1;
      total += 1;
    }
  }
}

/**
 * 整稿占位符样式继承（Batch 10）：带 `placeholder` 标记的顶层文本元素重新套用
 * 布局 titleStyle / bodyStyle + 占位符 textStyle（元素位置不做变化，位置只在
 * 新建页 / 切换版式时由版式引擎写入）。这就是「编辑占位符文本时保持布局样式」的服务端保证：
 * 编辑器保存的 paragraphs 不带样式时，读取/保存都会重新物化布局样式。
 */
export function applyPlaceholderInheritance(deck: DeckContent): void {
  for (const slide of deck.slides) {
    // Batch 15：自定义版式的有效样式 = base 布局样式 + 自定义覆盖（见 resolveLayoutStyle）。
    const style = resolveLayoutStyle(deck, slide.layout);
    if (!style) continue;
    const plan = effectiveLayoutPlaceholders(slide.layout, style.placeholders, deck.customLayouts);
    for (const element of slide.elements) {
      if (element.type !== "text" || !element.placeholder) continue;
      const role = element.placeholder;
      // Batch 11：footer 只继承 `placeholders.footer.textStyle`，不套用 bodyStyle
      // （页脚字号远小于正文，套 bodyStyle 会把页脚放大成正文）。
      const roleStyle = role === "title" ? style.titleStyle : role === "body" ? style.bodyStyle : undefined;
      const extra = plan[role]?.textStyle;
      element.paragraphs = applyPlaceholderTextStyle(element.paragraphs, roleStyle, extra);
    }
  }
}

function applyPlaceholderTextStyle(
  paragraphs: TextParagraph[],
  roleStyle: LayoutTitleStyle | LayoutBodyStyle | undefined,
  extra: LayoutPlaceholderTextStyle | undefined,
): TextParagraph[] {
  if (!roleStyle && !extra) return paragraphs;
  return paragraphs.map((paragraph) => {
    const next: TextParagraph = {
      ...paragraph,
      runs: paragraph.runs.map((run): TextRun => {
        const patched: TextRun = { ...run };
        if (roleStyle?.fontSize !== undefined) patched.size = roleStyle.fontSize;
        if (roleStyle?.color) patched.color = roleStyle.color;
        if ("bold" in (roleStyle ?? {}) && (roleStyle as LayoutTitleStyle).bold !== undefined) {
          patched.bold = (roleStyle as LayoutTitleStyle).bold;
        }
        if (extra?.fontSize !== undefined) patched.size = extra.fontSize;
        if (extra?.color) patched.color = extra.color;
        if (extra?.bold !== undefined) patched.bold = extra.bold;
        return patched;
      }),
    };
    if (roleStyle?.align) next.align = roleStyle.align;
    if ("lineHeight" in (roleStyle ?? {}) && (roleStyle as LayoutBodyStyle).lineHeight !== undefined) {
      next.lineHeight = (roleStyle as LayoutBodyStyle).lineHeight;
    }
    if (extra?.align) next.align = extra.align;
    if (extra?.lineHeight !== undefined) next.lineHeight = extra.lineHeight;
    return next;
  });
}

/**
 * 宽松规范化一个布局样式（读取旧存档 / 整稿保存使用）：未知字段丢弃、非法值回退，
 * 空样式返回 undefined。显式 PATCH 的严格校验在服务层完成（非法值给中文 400）。
 */
export function normalizeLayoutStyle(value: unknown, layout?: SlideLayout): SlideLayoutStyle | undefined {
  if (!isRecord(value)) return undefined;
  const style: SlideLayoutStyle = {};
  const background = normalizeBackground(value.background);
  if (background) style.background = background;
  if (isRecord(value.titleStyle)) {
    const titleStyle = layoutTitleStyleOf(value.titleStyle);
    if (titleStyle) style.titleStyle = titleStyle;
  }
  if (isRecord(value.bodyStyle)) {
    const bodyStyle = layoutBodyStyleOf(value.bodyStyle);
    if (bodyStyle) style.bodyStyle = bodyStyle;
  }
  const accentColor = cleanColor(value.accentColor);
  if (accentColor) style.accentColor = accentColor;
  if (value.placeholders !== undefined) {
    const placeholders = normalizeLayoutPlaceholders(value.placeholders, layout);
    if (placeholders) style.placeholders = placeholders;
  }
  // Batch 11：页脚文本（宽松规范化：截断到上限，空白 = 不配置）。
  if (value.footerText !== undefined && value.footerText !== null) {
    const footerText = rawText(value.footerText, MAX_FOOTER_TEXT).trim();
    if (footerText) style.footerText = footerText;
  }
  return Object.keys(style).length ? style : undefined;
}

/** 宽松规范化整份 deck 的布局表：只保留合法版式 id + 非空样式。 */
export function normalizeLayouts(value: unknown): DeckLayouts {
  if (!isRecord(value)) return {};
  const layouts: DeckLayouts = {};
  for (const layout of SLIDE_LAYOUTS) {
    const style = normalizeLayoutStyle(value[layout], layout);
    if (style) layouts[layout] = style;
  }
  return layouts;
}

// ------------------------------------------------- Batch 15：自定义版式规范化

/** 是否为合法的内置版式 id。 */
export function isBuiltinLayoutId(value: unknown): value is SlideLayout {
  return typeof value === "string" && (SLIDE_LAYOUTS as readonly string[]).includes(value);
}

/** 是否为 `custom:<slug>` 形式的自定义版式 key（不校验该 key 是否真实存在）。 */
export function isCustomLayoutId(value: unknown): value is CustomLayoutId {
  return typeof value === "string" && isCustomLayoutIdText(value);
}

/** `custom:` 前缀检查（容忍前后空白，返回是否带前缀）。 */
function isCustomLayoutIdText(value: string): boolean {
  return value.startsWith(CUSTOM_LAYOUT_PREFIX) && value.length > CUSTOM_LAYOUT_PREFIX.length;
}

/**
 * 严格规范化自定义版式 key：`custom:` + 1–48 位 `[a-z0-9_-]`（首字符必须是字母/数字）。
 * 非法返回 undefined；调用方据此给中文 400。
 */
export function normalizeCustomLayoutKey(value: unknown): CustomLayoutId | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().toLowerCase();
  return CUSTOM_LAYOUT_KEY_PATTERN.test(text) ? (text as CustomLayoutId) : undefined;
}

/** 生成一个不冲突的自定义版式 key（`custom:lay_<随机>`）。 */
export function createCustomLayoutKey(existing: ReadonlySet<string> = new Set<string>()): CustomLayoutId {
  let candidate = `${CUSTOM_LAYOUT_PREFIX}${uid("lay")}` as CustomLayoutId;
  while (existing.has(candidate)) candidate = `${CUSTOM_LAYOUT_PREFIX}${uid("lay")}` as CustomLayoutId;
  return candidate;
}

/** 宽松规范化一个自定义版式（读取旧档 / 整稿保存用）；非法返回 undefined。 */
export function normalizeCustomLayout(value: unknown): DeckCustomLayout | undefined {
  if (!isRecord(value)) return undefined;
  const name = cleanText(value.name, MAX_CUSTOM_LAYOUT_NAME);
  if (!name) return undefined;
  const base = cleanText(value.base, 40);
  if (!isBuiltinLayoutId(base)) return undefined;
  const layout: DeckCustomLayout = { name, base };
  if (isRecord(value.titleStyle)) {
    const titleStyle = layoutTitleStyleOf(value.titleStyle);
    if (titleStyle) layout.titleStyle = titleStyle;
  }
  if (isRecord(value.bodyStyle)) {
    const bodyStyle = layoutBodyStyleOf(value.bodyStyle);
    if (bodyStyle) layout.bodyStyle = bodyStyle;
  }
  if (value.placeholders !== undefined) {
    const placeholders = normalizeLayoutPlaceholders(value.placeholders, base);
    if (placeholders) layout.placeholders = placeholders;
  }
  if (value.footerText !== undefined && value.footerText !== null) {
    const footerText = rawText(value.footerText, MAX_FOOTER_TEXT).trim();
    if (footerText) layout.footerText = footerText;
  }
  return layout;
}

/**
 * 宽松规范化整份 deck 的自定义版式表：key 必须是 `custom:<slug>`、base 必须是内置版式、
 * 最多 20 个（按对象键顺序先到先得）。空表返回空对象。
 */
export function normalizeCustomLayouts(value: unknown): DeckCustomLayouts {
  if (!isRecord(value)) return {};
  const layouts: DeckCustomLayouts = {};
  for (const [rawKey, rawLayout] of Object.entries(value)) {
    if (Object.keys(layouts).length >= MAX_CUSTOM_LAYOUTS) break;
    const key = normalizeCustomLayoutKey(rawKey);
    if (!key || layouts[key]) continue;
    const layout = normalizeCustomLayout(rawLayout);
    if (layout) layouts[key] = layout;
  }
  return layouts;
}

/**
 * 严格校验整稿保存里的自定义版式（整稿 PATCH 用）：返回中文错误；合法返回 undefined。
 * `null` / 缺省表示清除全部自定义版式（与 sections 语义一致）。
 */
export function customLayoutsError(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (!isRecord(value)) return "customLayouts 需要对象（传 null 清除全部自定义版式）";
  const entries = Object.entries(value);
  if (entries.length > MAX_CUSTOM_LAYOUTS) return `自定义版式最多 ${MAX_CUSTOM_LAYOUTS} 个`;
  const names = new Set<string>();
  for (const [rawKey, rawLayout] of entries) {
    const key = normalizeCustomLayoutKey(rawKey);
    if (!key) return `自定义版式 key 无效：${rawKey || "（空）"}（需要 custom:<小写字母/数字/_/->，≤48 字符）`;
    if (!isRecord(rawLayout)) return `自定义版式「${key}」需要对象 {name,base,…}`;
    const name = typeof rawLayout.name === "string" ? rawLayout.name.trim() : "";
    if (!name) return `自定义版式「${key}」缺少名称`;
    if (name.length > MAX_CUSTOM_LAYOUT_NAME) return `自定义版式名称最多 ${MAX_CUSTOM_LAYOUT_NAME} 字`;
    if (names.has(name)) return `自定义版式名称重复：${name}`;
    names.add(name);
    if (!isBuiltinLayoutId(rawLayout.base)) {
      return `自定义版式「${name}」的基础版式无效：${cleanText(rawLayout.base, 40) || "（空）"}（必须是 8 个内置版式之一）`;
    }
  }
  return undefined;
}

/**
 * 自定义版式 / 内置版式 → 基础（内置）版式：自定义版式映射回它的 `base`；
 * 内置版式原样返回；未知 custom key 兜底 `title_content`（旧数据防御）。
 */
export function layoutBaseOf(customLayouts: DeckCustomLayouts | undefined, layout: SlideLayoutId): SlideLayout {
  if (!isCustomLayoutId(layout)) return layout;
  const custom = customLayouts?.[layout];
  return custom && isBuiltinLayoutId(custom.base) ? custom.base : "title_content";
}

/** 某 deck 里已知的版式 id（内置 8 + 自定义）。 */
export function isKnownLayoutId(
  deck: Pick<DeckContent, "customLayouts">,
  layout: unknown,
): layout is SlideLayoutId {
  return isBuiltinLayoutId(layout) || (isCustomLayoutId(layout) && Boolean(deck.customLayouts?.[layout]));
}

/** 某 deck 的全部自定义版式 key（按对象键顺序）。 */
export function customLayoutIds(deck: Pick<DeckContent, "customLayouts">): CustomLayoutId[] {
  return Object.keys(deck.customLayouts ?? {}).map((key) => key as CustomLayoutId);
}

/**
 * Batch 15：某个版式 id 的**有效布局样式**。
 * - 内置版式：`deck.layouts[layout]`；
 * - 自定义版式：base 版式样式的背景 / 强调色 + 自定义版式的 titleStyle / bodyStyle /
 *   placeholders / footerText（未设置的字段回退 base 版式）。
 * 未知自定义 key 返回 undefined。
 */
export function resolveLayoutStyle(
  deck: Pick<DeckContent, "layouts" | "customLayouts">,
  layout: SlideLayoutId,
): SlideLayoutStyle | undefined {
  if (!isCustomLayoutId(layout)) return deck.layouts?.[layout];
  const custom = deck.customLayouts?.[layout];
  if (!custom) return undefined;
  const base = deck.layouts?.[custom.base] ?? {};
  const style: SlideLayoutStyle = {};
  if (base.background) style.background = { ...base.background };
  if (base.accentColor) style.accentColor = base.accentColor;
  const titleStyle = custom.titleStyle ?? base.titleStyle;
  if (titleStyle) style.titleStyle = { ...titleStyle };
  const bodyStyle = custom.bodyStyle ?? base.bodyStyle;
  if (bodyStyle) style.bodyStyle = { ...bodyStyle };
  const placeholders = custom.placeholders ?? base.placeholders;
  if (placeholders) style.placeholders = JSON.parse(JSON.stringify(placeholders)) as SlideLayoutPlaceholders;
  const footerText = custom.footerText ?? base.footerText;
  if (footerText) style.footerText = footerText;
  return Object.keys(style).length ? style : undefined;
}

/** 取某个版式的布局默认样式（内置或自定义；没有时返回 undefined）。 */
export function slideLayoutStyle(
  deck: Pick<DeckContent, "layouts" | "customLayouts">,
  layout: SlideLayoutId,
): SlideLayoutStyle | undefined {
  return resolveLayoutStyle(deck, layout);
}

/**
 * 一页的「有效背景」：页面自己的 background 优先，其次布局背景；都没有返回 undefined
 * （由渲染器回退到主题背景）。导出 PPTX / HTML 与画布渲染共用这一条规则。
 */
export function resolveSlideBackground(
  deck: Pick<DeckContent, "layouts" | "customLayouts">,
  slide: Pick<Slide, "layout" | "background">,
): SlideBackground | undefined {
  return slide.background ?? resolveLayoutStyle(deck, slide.layout)?.background;
}

function normalizeRun(value: unknown): TextRun {
  const raw = typeof value === "string" ? { text: value } : record(value);
  const run: TextRun = { text: rawText(raw.text, MAX_RUN_TEXT) };
  const bold = bool(raw.bold);
  if (bold !== undefined) run.bold = bold;
  const italic = bool(raw.italic);
  if (italic !== undefined) run.italic = italic;
  const underline = bool(raw.underline);
  if (underline !== undefined) run.underline = underline;
  const strike = bool(raw.strike);
  if (strike !== undefined) run.strike = strike;
  const color = cleanColor(raw.color);
  if (color) run.color = color;
  if (raw.size !== undefined) run.size = numberValue(raw.size, 20, 6, 200);
  const font = rawText(raw.font, 160).trim();
  if (font) run.font = font;
  const link = cleanLink(raw.link);
  if (link) run.link = link;
  return run;
}

export function normalizeParagraph(value: unknown): TextParagraph {
  if (typeof value === "string") {
    return { runs: [{ text: rawText(value, MAX_RUN_TEXT) }] };
  }
  const raw = record(value);
  const sourceRuns = Array.isArray(raw.runs) ? raw.runs : typeof raw.text === "string" ? [{ text: raw.text }] : [];
  const runs = sourceRuns.slice(0, MAX_RUNS_PER_PARAGRAPH).map(normalizeRun);
  let used = 0;
  for (const run of runs) used += run.text.length;
  if (used > MAX_PARAGRAPH_TEXT) {
    // 一段文字的超长输入按总上限截断，而不是整段丢弃。
    let remaining = MAX_PARAGRAPH_TEXT;
    for (const run of runs) {
      const next = Math.max(0, Math.min(run.text.length, remaining));
      run.text = run.text.slice(0, next);
      remaining -= next;
      if (!remaining) break;
    }
  }
  const paragraph: TextParagraph = { runs };
  const align = pickEnum(raw.align, ["left", "center", "right"] as const, "" as TextAlign);
  if (align) paragraph.align = align;
  if (raw.level !== undefined) paragraph.level = intValue(raw.level, 0, 0, 8);
  const bullet = bool(raw.bullet);
  if (bullet !== undefined) paragraph.bullet = bullet;
  if (raw.spaceBefore !== undefined) paragraph.spaceBefore = numberValue(raw.spaceBefore, 0, 0, 200);
  if (raw.spaceAfter !== undefined) paragraph.spaceAfter = numberValue(raw.spaceAfter, 0, 0, 200);
  if (raw.lineHeight !== undefined) paragraph.lineHeight = numberValue(raw.lineHeight, 1.2, 0.6, 4);
  return paragraph;
}

export function normalizeParagraphs(value: unknown, fallbackText = ""): TextParagraph[] {
  let source: unknown = value;
  if (source === undefined || source === null) {
    source = fallbackText ? fallbackText.split(/\r?\n/) : [];
  }
  const list = Array.isArray(source) ? source : typeof source === "string" ? source.split(/\r?\n/) : [];
  const paragraphs = list.slice(0, MAX_PARAGRAPHS).map(normalizeParagraph);
  // 空文本也保留一个空段落，这样元素仍然可以被双击编辑。
  return paragraphs.length ? paragraphs : [{ runs: [] }];
}

/** 版式引擎与模板共用的富文本构造：一段行内文本 → 规范化段落。 */
export function makeParagraph(
  text: string,
  options: Partial<Omit<TextParagraph, "runs">> & Partial<Omit<TextRun, "text">> = {},
): TextParagraph {
  const { bold, italic, underline, strike, color, size, font, link, ...paragraphOptions } = options;
  return normalizeParagraph({
    ...paragraphOptions,
    runs: [
      {
        text,
        ...(bold !== undefined ? { bold } : {}),
        ...(italic !== undefined ? { italic } : {}),
        ...(underline !== undefined ? { underline } : {}),
        ...(strike !== undefined ? { strike } : {}),
        ...(color !== undefined ? { color } : {}),
        ...(size !== undefined ? { size } : {}),
        ...(font !== undefined ? { font } : {}),
        ...(link !== undefined ? { link } : {}),
      },
    ],
  });
}

function normalizeElementId(value: unknown, used: Set<string>): string {
  const id = cleanText(value, 64);
  if (id && /^[A-Za-z0-9_-]{1,64}$/.test(id) && !used.has(id)) {
    used.add(id);
    return id;
  }
  let next = uid("el");
  while (used.has(next)) next = uid("el");
  used.add(next);
  return next;
}

export function defaultElementBox(index: number, size: DeckSize = DEFAULT_SIZE): Box {
  // 存储里的元素缺坐标时的兜底：沿内容区向下堆叠，避免所有元素叠在 (0,0)。
  const width = Math.max(16, size.width - 144);
  const y = Math.min(110 + index * 58, Math.max(0, size.height - 120));
  return { x: 72, y, w: width, h: 56 };
}

/** 把任意输入钳制为合法几何：位置在画布内，尺寸 16..2 倍画布，旋转归一到 [0,360)。 */
export function clampBox(raw: Json, fallback: Box, size: DeckSize = DEFAULT_SIZE): Box {
  const x = numberValue(raw.x, fallback.x, 0, size.width);
  const y = numberValue(raw.y, fallback.y, 0, size.height);
  const w = numberValue(raw.w, fallback.w, 16, size.width * 2);
  const h = numberValue(raw.h, fallback.h, 16, size.height * 2);
  return { x, y, w, h };
}

export function normalizeRotation(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  const mod = number % 360;
  return Math.round((mod < 0 ? mod + 360 : mod) * 10) / 10;
}

export function inferElementType(raw: Json): SlideElementType {
  const declared = pickEnum(raw.type, ELEMENT_TYPES, "" as SlideElementType);
  if (declared) return declared;
  if (Array.isArray(raw.children)) return "group";
  if (raw.shape !== undefined && !Array.isArray(raw.paragraphs) && !Array.isArray(raw.runs)) return "shape";
  if (Array.isArray(raw.paragraphs) || typeof raw.text === "string" || Array.isArray(raw.runs)) return "text";
  if (raw.src !== undefined || raw.url !== undefined) return "image";
  if (raw.shape !== undefined) return "shape";
  // 兼容 `{type:"table", data:{rows,header,colWidths}}` 的嵌套写法（Batch 2 契约）。
  if (Array.isArray(raw.rows) || (isRecord(raw.data) && Array.isArray(raw.data.rows))) return "table";
  if (raw.chartType !== undefined || raw.data !== undefined) return "chart";
  return "text";
}

/**
 * 表格行的规范化（Batch 2）：支持两种输入形状——
 * - 历史契约：`{ type:"table", rows, header, colWidths }`
 * - 新契约：`{ type:"table", data:{ rows, header, colWidths } }`
 * 输出统一使用历史契约的顶层字段（旧 deck / 旧 UI / PPTX 导出都不需要改）。
 */
function normalizeTableRows(value: unknown): string[][] {
  if (!Array.isArray(value)) return [];
  const rows = value.slice(0, MAX_TABLE_ROWS).filter((row): row is unknown[] => Array.isArray(row));
  return rows.map((row) => row.slice(0, MAX_TABLE_COLS).map((cell) => rawText(cell, MAX_TABLE_CELL)));
}

/** 列宽规范化：只保留正数、按列数截断；全为 0 / 非法时返回 undefined。 */
export function normalizeTableColWidths(value: unknown, size: DeckSize = DEFAULT_SIZE): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const widths = value
    .slice(0, MAX_TABLE_COLS)
    .map((width) => Math.round(numberValue(width, 0, 0, size.width * 2)))
    .filter((width) => width > 0);
  return widths.length ? widths : undefined;
}

/** 表格列数（取最长一行；空表为 0）。 */
export function tableColumnCount(rows: string[][]): number {
  return rows.reduce((max, row) => Math.max(max, row.length), 0);
}

function mergeArea(r: number, c: number, rowspan: number, colspan: number): string[] {
  const cells: string[] = [];
  for (let row = r; row < r + rowspan; row += 1) {
    for (let column = c; column < c + colspan; column += 1) cells.push(`${row}:${column}`);
  }
  return cells;
}

function mergeRecord(value: unknown): { r: number; c: number; rowspan: number; colspan: number } | undefined {
  const raw = record(value);
  const r = Math.trunc(Number(raw.r));
  const c = Math.trunc(Number(raw.c));
  const rowspan = Math.trunc(Number(raw.rowspan ?? 1));
  const colspan = Math.trunc(Number(raw.colspan ?? 1));
  if (![r, c, rowspan, colspan].every((number) => Number.isFinite(number))) return undefined;
  return { r, c, rowspan, colspan };
}

/**
 * 宽松规范化表格合并单元格（Batch 4，读旧档 / 整稿保存用）：
 * 越界、跨度为 1×1、与已接受区域重叠的条目直接丢弃（不写坏库），保持锚点顺序。
 */
export function normalizeTableMerges(value: unknown, rowCount: number, colCount: number): TableMerge[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const maxRows = Math.max(0, Math.min(MAX_TABLE_ROWS, Math.trunc(rowCount)));
  const maxCols = Math.max(0, Math.min(MAX_TABLE_COLS, Math.trunc(colCount)));
  const occupied = new Set<string>();
  const merges: TableMerge[] = [];
  for (const item of value.slice(0, MAX_TABLE_MERGES)) {
    const parsed = mergeRecord(item);
    if (!parsed) continue;
    const { r, c, rowspan, colspan } = parsed;
    if (r < 0 || c < 0 || rowspan < 1 || colspan < 1) continue;
    if (rowspan === 1 && colspan === 1) continue;
    if (r + rowspan > maxRows || c + colspan > maxCols) continue;
    const area = mergeArea(r, c, rowspan, colspan);
    if (area.some((cell) => occupied.has(cell))) continue;
    for (const cell of area) occupied.add(cell);
    merges.push({ r, c, rowspan, colspan });
  }
  merges.sort((left, right) => left.r - right.r || left.c - right.c);
  return merges.length ? merges : undefined;
}

/**
 * 严格校验表格合并单元格（服务层 PATCH 用）：返回中文错误信息；合法返回 undefined。
 * `null` / `[]` 表示清除合并（合法）；越界、非整数、1×1、重叠、超过上限都拒绝。
 */
export function tableMergesError(value: unknown, rowCount: number, colCount: number): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (!Array.isArray(value)) return "合并单元格需要数组（null 清除）";
  if (value.length > MAX_TABLE_MERGES) return `合并单元格最多 ${MAX_TABLE_MERGES} 个`;
  const maxRows = Math.max(0, Math.min(MAX_TABLE_ROWS, Math.trunc(rowCount)));
  const maxCols = Math.max(0, Math.min(MAX_TABLE_COLS, Math.trunc(colCount)));
  const occupied = new Set<string>();
  for (const item of value) {
    const raw = record(item);
    const numbers = [raw.r, raw.c, raw.rowspan ?? 1, raw.colspan ?? 1].map((entry) => Number(entry));
    if (!numbers.every((number) => Number.isInteger(number))) {
      return "合并单元格格式无效：需要整数 r/c/rowspan/colspan";
    }
    const parsed = mergeRecord(item);
    if (!parsed) return "合并单元格格式无效：需要整数 r/c/rowspan/colspan";
    const { r, c, rowspan, colspan } = parsed;
    if (r < 0 || c < 0) return "合并单元格的 r/c 不能为负";
    if (rowspan < 1 || colspan < 1) return "合并单元格的 rowspan/colspan 至少为 1";
    if (rowspan === 1 && colspan === 1) return "合并单元格至少跨 2 行或 2 列";
    if (r + rowspan > maxRows || c + colspan > maxCols) {
      return `合并区域超出表格范围（表格 ${maxRows} 行 × ${maxCols} 列）`;
    }
    const area = mergeArea(r, c, rowspan, colspan);
    if (area.some((cell) => occupied.has(cell))) return "合并区域不能重叠";
    for (const cell of area) occupied.add(cell);
  }
  return undefined;
}

function normalizeChartData(value: unknown): ChartElement["data"] {
  const raw = record(value);
  const labels = Array.isArray(raw.labels)
    ? raw.labels.slice(0, MAX_CHART_LABELS).map((label) => cleanText(label, 80))
    : [];
  const series = Array.isArray(raw.series)
    ? raw.series
        .slice(0, MAX_CHART_SERIES)
        .map((item, index): ChartSeries => {
          const entry = record(item);
          const values = Array.isArray(entry.values)
            ? entry.values.slice(0, MAX_CHART_VALUES).map((number) => {
                const parsed = Number(number);
                return Number.isFinite(parsed) ? parsed : 0;
              })
            : [];
          const seriesItem: ChartSeries = { name: cleanText(entry.name, 60) || `系列 ${index + 1}`, values };
          const color = cleanColor(entry.color);
          if (color) seriesItem.color = color;
          return seriesItem;
        })
    : [];
  return { labels, series };
}

/** 图表调色板规范化（Batch 2）：最多 12 个合法颜色，非法/空数组直接丢弃。 */
export function normalizeChartColors(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const colors = value
    .slice(0, MAX_CHART_SERIES)
    .map((item) => cleanColor(item))
    .filter((item): item is string => Boolean(item));
  return colors.length ? colors : undefined;
}

export interface NormalizeElementOptions {
  size?: DeckSize;
  fallbackBox?: Box;
  usedIds?: Set<string>;
  /** 组合祖先层数：0 = 顶层元素；达到 MAX_GROUP_DEPTH 后更深一层的组合会被展开。 */
  groupDepth?: number;
  /** 动画 order 缺失时的补齐值（数组顺序 / 服务层计算的 max+1）。 */
  animationOrder?: number;
}

/** 元素数组的包围盒（组合的默认几何；纯空数组返回 undefined）。 */
export function elementsBoundingBox(elements: SlideElement[]): Box | undefined {
  if (!elements.length) return undefined;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const element of elements) {
    minX = Math.min(minX, element.x);
    minY = Math.min(minY, element.y);
    maxX = Math.max(maxX, element.x + element.w);
    maxY = Math.max(maxY, element.y + element.h);
  }
  return { x: minX, y: minY, w: Math.max(16, maxX - minX), h: Math.max(16, maxY - minY) };
}

/**
 * 规范化组合的子元素：共享 id 集合（组内 id 也全局唯一）、最多 100 个；
 * 嵌套超过 MAX_GROUP_DEPTH 时把更深的组合「展开」成同级元素，保证内容不丢失。
 */
function normalizeGroupChildren(
  value: unknown,
  size: DeckSize,
  usedIds: Set<string>,
  parentGroupDepth: number,
  indexOffset: number,
): SlideElement[] {
  if (!Array.isArray(value)) return [];
  const list = value.slice(0, MAX_GROUP_CHILDREN);
  const children: SlideElement[] = [];
  for (const item of list) {
    const raw = record(item);
    const isGroup = inferElementType(raw) === "group";
    if (isGroup && parentGroupDepth + 1 >= MAX_GROUP_DEPTH) {
      children.push(...normalizeGroupChildren(raw.children, size, usedIds, parentGroupDepth, indexOffset + children.length));
      continue;
    }
    children.push(
      normalizeElement(item, indexOffset + children.length, {
        size,
        usedIds,
        groupDepth: parentGroupDepth + 1,
        fallbackBox: defaultElementBox(indexOffset + children.length, size),
      }),
    );
  }
  return children;
}

/**
 * 规范化任意元素输入。缺省坐标按 fallbackBox / 数值顺序自动排布；类型由字段推断；
 * 文本、表格、图表各自的上限在这里统一执行。组合（group）的 children 用绝对坐标，
 * 自身几何缺省时取子元素包围盒。
 */
export function normalizeElement(value: unknown, index = 0, options: NormalizeElementOptions = {}): SlideElement {
  const raw = record(value);
  const size = options.size ?? DEFAULT_SIZE;
  const type = inferElementType(raw);
  const usedIds = options.usedIds ?? new Set<string>();
  // 只有顶层元素接受入场动画：组合的子元素在规范化时剥离动画（组合整体生效）。
  const animation =
    (options.groupDepth ?? 0) === 0
      ? normalizeAnimation(raw.animation, options.animationOrder ?? index)
      : undefined;
  // Batch 10：链接同样只有顶层元素生效（组合子元素不能单独跳转；组合本身可以带链接）。
  const link = (options.groupDepth ?? 0) === 0 ? normalizeElementLink(raw.link) : undefined;
  // Batch 13：元素锁定只有显式 true 才写字段（false / 旧档 / 垃圾值都不写，保持 JSON 干净）。
  const locked = bool(raw.locked) === true;

  if (type === "group") {
    const children = normalizeGroupChildren(raw.children, size, usedIds, options.groupDepth ?? 0, index);
    const fallback = options.fallbackBox ?? elementsBoundingBox(children) ?? defaultElementBox(index, size);
    const box = clampBox(raw, fallback, size);
    const group: GroupElement = {
      id: normalizeElementId(raw.id, usedIds),
      ...box,
      rotation: normalizeRotation(raw.rotation),
      z: intValue(raw.z, index, 0, MAX_ELEMENT_Z),
      ...(animation ? { animation } : {}),
      ...(link ? { link } : {}),
      ...(locked ? { locked: true } : {}),
      type: "group",
      children,
    };
    return group;
  }

  const fallback = options.fallbackBox ?? defaultElementBox(index, size);
  const box = (() => {
    if (type === "shape" && normalizeShapeKind(raw.shape) === "line") {
      // 线条的 h 允许更小（0），否则渲染与导出都会变成一条粗矩形。
      const lineBox = clampBox(raw, fallback, size);
      return { ...lineBox, h: numberValue(raw.h, Math.max(2, fallback.h), 0, size.height * 2) };
    }
    return clampBox(raw, fallback, size);
  })();
  const base: ElementBase = {
    id: normalizeElementId(raw.id, usedIds),
    ...box,
    rotation: normalizeRotation(raw.rotation),
    z: intValue(raw.z, index, 0, MAX_ELEMENT_Z),
    ...(animation ? { animation } : {}),
    ...(link ? { link } : {}),
    ...(locked ? { locked: true } : {}),
  };

  switch (type) {
    case "image": {
      const element: ImageElement = {
        ...base,
        type: "image",
        src: normalizeImageSrc(raw.src ?? raw.url),
        fit: pickEnum(raw.fit, ["cover", "contain"] as const, "cover"),
        radius: numberValue(raw.radius, 0, 0, 200),
        opacity: numberValue(raw.opacity, 1, 0.05, 1),
        mask: pickEnum(raw.mask, IMAGE_MASKS, "rect"),
      };
      const crop = normalizeImageCrop(raw.crop);
      if (crop) element.crop = crop;
      return element;
    }
    case "shape": {
      const element: ShapeElement = {
        ...base,
        type: "shape",
        shape: normalizeShapeKind(raw.shape),
        strokeWidth: numberValue(raw.strokeWidth, 0, 0, 40),
        radius: numberValue(raw.radius, 0, 0, 200),
      };
      const fill = cleanColor(raw.fill);
      if (fill) element.fill = fill;
      const stroke = cleanColor(raw.stroke);
      if (stroke) element.stroke = stroke;
      if (element.shape !== "line") {
        const text = rawText(raw.text, MAX_PARAGRAPH_TEXT);
        if (text) element.text = text;
        const textColor = cleanColor(raw.textColor);
        if (textColor) element.textColor = textColor;
        if (raw.fontSize !== undefined && raw.fontSize !== null) {
          element.fontSize = numberValue(raw.fontSize, 18, 8, 120);
        }
        const bold = bool(raw.bold);
        if (bold !== undefined) element.bold = bold;
        const italic = bool(raw.italic);
        if (italic !== undefined) element.italic = italic;
        const align = pickEnum(raw.align, ["left", "center", "right"] as const, "" as TextAlign);
        if (align) element.align = align;
      }
      return element;
    }
    case "table": {
      const rawStyle = record(raw.style);
      // Batch 2：兼容数据放在 data 里的写法（rows/header/colWidths 三种字段）。
      const rawData = isRecord(raw.data) ? raw.data : {};
      const rows = normalizeTableRows(raw.rows ?? rawData.rows);
      const element: TableElement = {
        ...base,
        type: "table",
        rows,
        header: bool(raw.header ?? rawData.header) ?? true,
      };
      const colWidths = normalizeTableColWidths(raw.colWidths ?? rawData.colWidths, size);
      if (colWidths) element.colWidths = colWidths;
      // Batch 4：合并单元格（兼容 data.merges 嵌套写法；越界/重叠条目宽松丢弃）。
      const merges = normalizeTableMerges(raw.merges ?? rawData.merges, rows.length, tableColumnCount(rows));
      if (merges) element.merges = merges;
      const style: NonNullable<TableElement["style"]> = {};
      if (rawStyle.fontSize !== undefined) style.fontSize = numberValue(rawStyle.fontSize, 14, 6, 72);
      const headerBg = cleanColor(rawStyle.headerBg);
      if (headerBg) style.headerBg = headerBg;
      const borderColor = cleanColor(rawStyle.borderColor);
      if (borderColor) style.borderColor = borderColor;
      const align = pickEnum(rawStyle.align, ["left", "center", "right"] as const, "" as TextAlign);
      if (align) style.align = align;
      const cellBg = cleanColor(rawStyle.cellBg);
      if (cellBg) style.cellBg = cellBg;
      if (Object.keys(style).length) element.style = style;
      return element;
    }
    case "chart": {
      const element: ChartElement = {
        ...base,
        type: "chart",
        chartType: pickEnum(raw.chartType, CHART_TYPES, "bar"),
        data: normalizeChartData(raw.data),
      };
      const title = cleanText(raw.title, 120);
      if (title) element.title = title;
      const legend = bool(raw.legend);
      if (legend !== undefined) element.legend = legend;
      const dataLabels = bool(raw.dataLabels);
      if (dataLabels !== undefined) element.dataLabels = dataLabels;
      const colors = normalizeChartColors(raw.colors);
      if (colors) element.colors = colors;
      const xAxisTitle = cleanText(raw.xAxisTitle, 60);
      if (xAxisTitle) element.xAxisTitle = xAxisTitle;
      const yAxisTitle = cleanText(raw.yAxisTitle, 60);
      if (yAxisTitle) element.yAxisTitle = yAxisTitle;
      return element;
    }
    case "text":
    default: {
      const rawStyle = record(raw.style);
      const paragraphs = normalizeParagraphs(raw.paragraphs, rawText(raw.text, MAX_ELEMENT_TEXT));
      const total = paragraphs.reduce(
        (sum, paragraph) => sum + paragraph.runs.reduce((inner, run) => inner + run.text.length, 0),
        0,
      );
      if (total > MAX_ELEMENT_TEXT) {
        let remaining = MAX_ELEMENT_TEXT;
        for (const paragraph of paragraphs) {
          for (const run of paragraph.runs) {
            run.text = run.text.slice(0, Math.max(0, remaining));
            remaining -= run.text.length;
          }
        }
      }
      const element: TextElement = { ...base, type: "text", paragraphs };
      // Batch 10：母版占位符标记只保留在顶层文本元素上（读取旧档时未知值自动丢弃）。
      if ((options.groupDepth ?? 0) === 0) {
        const placeholder = pickEnum(raw.placeholder, PLACEHOLDER_ROLES, "" as PlaceholderRole);
        if (placeholder) element.placeholder = placeholder;
      }
      const style: NonNullable<TextElement["style"]> = {};
      const fill = cleanColor(rawStyle.fill);
      if (fill) style.fill = fill;
      if (rawStyle.padding !== undefined) style.padding = numberValue(rawStyle.padding, 0, 0, 120);
      if (rawStyle.valign !== undefined) style.valign = pickEnum(rawStyle.valign, ["top", "middle", "bottom"] as const, "top");
      if (Object.keys(style).length) element.style = style;
      return element;
    }
  }
}

export function normalizeElementList(
  value: unknown,
  size: DeckSize = DEFAULT_SIZE,
  usedIds: Set<string> = new Set(),
): SlideElement[] {
  const list = Array.isArray(value) ? value.slice(0, MAX_ELEMENTS_PER_SLIDE) : [];
  // 未显式给出 order 的动画按元素在数组中的顺序依次补齐（0,1,2…），
  // 显式 order 会推进游标，避免自动补齐与手工顺序撞车。
  let nextOrder = MIN_ANIMATION_ORDER;
  return list.map((item, index) => {
    const element = normalizeElement(item, index, {
      size,
      fallbackBox: defaultElementBox(index, size),
      usedIds,
      animationOrder: nextOrder,
    });
    if (element.animation) {
      nextOrder = Math.min(MAX_ANIMATION_ORDER, Math.max(nextOrder, element.animation.order + 1));
    }
    return element;
  });
}

function normalizeSlideId(value: unknown, used: Set<string>): string {
  const id = cleanText(value, 64);
  if (id && /^[A-Za-z0-9_-]{1,64}$/.test(id) && !used.has(id)) {
    used.add(id);
    return id;
  }
  let next = uid("sl");
  while (used.has(next)) next = uid("sl");
  used.add(next);
  return next;
}

export function normalizeSlide(
  value: unknown,
  index = 0,
  theme: DeckTheme = DEFAULT_THEME,
  size: DeckSize = DEFAULT_SIZE,
  usedSlideIds: Set<string> = new Set(),
  customLayouts: DeckCustomLayouts = {},
): Slide {
  void theme;
  void index;
  const raw = record(value);
  const id = normalizeSlideId(raw.id, usedSlideIds);
  const slide: Slide = {
    id,
    // Batch 15：自定义版式 id 只有在该 deck 的 customLayouts 里真实存在时才保留；
    // 未知 id / 旧 deck 一律回退内置版式（宽松规范化不抛错）。
    layout: normalizeSlideLayoutId(raw.layout, customLayouts),
    notes: rawText(raw.notes, MAX_NOTES),
    transition: pickEnum(raw.transition, SLIDE_TRANSITIONS, "none"),
    elements: normalizeElementList(raw.elements, size, new Set()),
  };
  const background = normalizeBackground(raw.background);
  if (background) slide.background = background;
  // Batch 11：只有显式 true 才是隐藏页；false / 缺失都不写字段（旧档保持原样）。
  if (raw.hidden === true) slide.hidden = true;
  return slide;
}

/** 宽松解析 slide.layout：已知自定义版式 key 保留，其余回退内置版式。 */
export function normalizeSlideLayoutId(value: unknown, customLayouts: DeckCustomLayouts = {}): SlideLayoutId {
  if (typeof value === "string") {
    const text = value.trim();
    if (isCustomLayoutId(text) && customLayouts[text]) return text as CustomLayoutId;
  }
  return pickEnum(value, SLIDE_LAYOUTS, "title_content");
}

/**
 * 分节宽松规范化（Batch 4，读旧档 / 整稿保存用）：
 * 最多 50 节；节名截断到 80 字；非法/重复节 id 重新生成；未知页 id / 跨节重复页丢弃，
 * 节内页按 deck 页序排序（保证分组显示与整稿页序一致）。空节保留（用户可能刚新建）。
 */
export function normalizeSections(value: unknown, slides: Slide[]): DeckSection[] {
  if (!Array.isArray(value)) return [];
  const slideOrder = new Map(slides.map((slide, index) => [slide.id, index]));
  const usedSectionIds = new Set<string>();
  const usedSlideIds = new Set<string>();
  const sections: DeckSection[] = [];
  for (const item of value.slice(0, MAX_SECTIONS)) {
    const raw = record(item);
    const name = cleanText(raw.name, MAX_SECTION_NAME);
    if (!name) continue;
    let id = cleanText(raw.id, 64);
    if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || usedSectionIds.has(id)) {
      do {
        id = uid("sec");
      } while (usedSectionIds.has(id));
    }
    usedSectionIds.add(id);
    const slideIds = Array.isArray(raw.slideIds)
      ? [...new Set(raw.slideIds.map((slideId) => cleanText(slideId, 64)).filter((slideId) => slideOrder.has(slideId) && !usedSlideIds.has(slideId)))]
      : [];
    slideIds.sort((left, right) => (slideOrder.get(left) ?? 0) - (slideOrder.get(right) ?? 0));
    for (const slideId of slideIds) usedSlideIds.add(slideId);
    sections.push({ id, name, slideIds });
  }
  return sections;
}

/**
 * 严格校验分节（服务层整稿 PATCH 用）：返回中文错误信息；合法返回 undefined。
 * 规则：≤50 节、节 id 合法且唯一、节名 1–80 字、slideIds 都是 deck 里真实存在的页且全局不重复。
 */
export function sectionsError(value: unknown, slides: Slide[]): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (!Array.isArray(value)) return "分节需要数组（传 null 清除全部分节）";
  if (value.length > MAX_SECTIONS) return `分节最多 ${MAX_SECTIONS} 个`;
  const slideIds = new Set(slides.map((slide) => slide.id));
  const usedSectionIds = new Set<string>();
  const usedSlideIds = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return "分节格式无效：每节需要 {id,name,slideIds}";
    const raw = item as Record<string, unknown>;
    const id = cleanText(raw.id, 64);
    if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return "分节 id 无效：需要 1–64 位字母、数字、下划线或连字符";
    if (usedSectionIds.has(id)) return `分节 id 重复：${id}`;
    usedSectionIds.add(id);
    const name = cleanText(raw.name, MAX_SECTION_NAME);
    if (!name) return `分节「${id}」缺少名称`;
    if (raw.name !== undefined && typeof raw.name === "string" && raw.name.trim().length > MAX_SECTION_NAME) {
      return `分节名称最多 ${MAX_SECTION_NAME} 字`;
    }
    if (!Array.isArray(raw.slideIds)) return `分节「${name}」的 slideIds 需要数组`;
    for (const slideIdRaw of raw.slideIds) {
      const slideId = cleanText(slideIdRaw, 64);
      if (!slideId || !slideIds.has(slideId)) return `分节「${name}」引用了不存在的幻灯片：${slideId || "（空）"}`;
      if (usedSlideIds.has(slideId)) return `幻灯片 ${slideId} 最多只能属于一个分节`;
      usedSlideIds.add(slideId);
    }
  }
  return undefined;
}

/** 删除页 / 重排页后同步分节：丢弃已删除页的引用、按新页序排序；没有分节时保持原样。 */
export function reconcileSections(deck: DeckContent): void {
  if (!Array.isArray(deck.sections)) return;
  const sections = normalizeSections(deck.sections, deck.slides);
  if (sections.length) deck.sections = sections;
  else delete deck.sections;
}

/**
 * Batch 12：宽松规范化自动放映设置（读取旧档 / 整稿保存用）。
 * 未知字段丢弃、`intervalSec` 钳制到 1–120；没有任何合法字段时返回 undefined
 * （deck 保持规范形状，旧档不会凭空多出空对象）。
 */
export function normalizeAutoPlay(value: unknown): DeckAutoPlay | undefined {
  if (!isRecord(value)) return undefined;
  const autoPlay: DeckAutoPlay = {};
  const enabled = bool(value.enabledByDefault);
  if (enabled !== undefined) autoPlay.enabledByDefault = enabled;
  if (value.intervalSec !== undefined) {
    const parsed = typeof value.intervalSec === "number" ? value.intervalSec : Number(value.intervalSec);
    if (Number.isFinite(parsed)) {
      autoPlay.intervalSec = Math.round(numberValue(parsed, DEFAULT_AUTO_PLAY_INTERVAL, MIN_AUTO_PLAY_INTERVAL, MAX_AUTO_PLAY_INTERVAL));
    }
  }
  const loop = bool(value.loop);
  if (loop !== undefined) autoPlay.loop = loop;
  return Object.keys(autoPlay).length ? autoPlay : undefined;
}

/** Batch 12：宽松规范化页码起始编号（1–999 取整；非法返回 undefined）。 */
export function normalizeSlideNumberStart(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "" || typeof value === "boolean") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.min(MAX_SLIDE_NUMBER_START, Math.max(MIN_SLIDE_NUMBER_START, Math.round(parsed)));
}

/** 该 deck 是否显示幻灯片编号（只有显式 true 才算开启）。 */
export function deckShowSlideNumbers(deck: Pick<DeckContent, "showSlideNumbers">): boolean {
  return deck?.showSlideNumbers === true;
}

/** 该 deck 的页码起始编号（缺省 / 非法时回退 1）。 */
export function deckSlideNumberStart(deck: Pick<DeckContent, "slideNumberStart">): number {
  return normalizeSlideNumberStart(deck?.slideNumberStart) ?? MIN_SLIDE_NUMBER_START;
}

/**
 * 第 `slideIndex` 页（0 起）的页码：`编号起始 + 页序`。
 * 放映 / 打印 / HTML / PPTX 的调用方各自传入「实际输出页序」，隐藏页被跳过后
 * 页码自然按可见页连续；编辑器官网页码按 deck 页序。
 */
export function slidePageNumber(deck: Pick<DeckContent, "slideNumberStart">, slideIndex: number): number {
  const index = Number.isFinite(slideIndex) ? Math.max(0, Math.trunc(slideIndex)) : 0;
  return deckSlideNumberStart(deck) + index;
}

/** 把文本里的 `{page}` 全部替换成当前页码（非法页码按 0 处理）；没有变量时原样返回。 */
export function replacePageToken(text: string, pageNumber: number): string {
  if (typeof text !== "string" || !text.includes(PAGE_NUMBER_TOKEN)) return text;
  const number = Number.isFinite(pageNumber) ? Math.max(0, Math.round(pageNumber)) : 0;
  return text.split(PAGE_NUMBER_TOKEN).join(String(number));
}

/**
 * 渲染 / 导出前把 footer 占位符元素文本里的 `{page}` 替换成当前页码。
 * 没有需要替换的页脚内容时返回**原对象**（避免无谓深拷贝）；需要替换时返回深拷贝，
 * 不修改传入的 deck。
 */
export function slideWithPageTokens(slide: Slide, pageNumber: number): Slide {
  const hasToken = slide.elements.some(
    (element) =>
      element.type === "text" &&
      element.placeholder === "footer" &&
      element.paragraphs.some((paragraph) => paragraph.runs.some((run) => run.text.includes(PAGE_NUMBER_TOKEN))),
  );
  if (!hasToken) return slide;
  const copy = cloneJson(slide);
  for (const element of copy.elements) {
    if (element.type !== "text" || element.placeholder !== "footer") continue;
    for (const paragraph of element.paragraphs) {
      for (const run of paragraph.runs) run.text = replacePageToken(run.text, pageNumber);
    }
  }
  return copy;
}

export function normalizeDeck(value: unknown, fallbackTheme: DeckTheme = DEFAULT_THEME): DeckContent {
  const raw = record(value);
  const theme = raw.theme === undefined ? { ...fallbackTheme } : normalizeTheme(raw.theme, fallbackTheme);
  const size = normalizeSize(raw.size);
  // Batch 15：自定义版式必须先于 slides 规范化（slide.layout 需要知道哪些 custom key 合法）。
  const customLayouts = normalizeCustomLayouts(raw.customLayouts);
  const rawSlides = Array.isArray(raw.slides) ? raw.slides.slice(0, MAX_SLIDES) : [];
  const used = new Set<string>();
  const slides = rawSlides.map((item, index) => normalizeSlide(item, index, theme, size, used, customLayouts));
  const deck: DeckContent = { schema: SLIDES_SCHEMA, size, theme, slides };
  if (Object.keys(customLayouts).length) deck.customLayouts = customLayouts;
  const layouts = normalizeLayouts(raw.layouts);
  if (Object.keys(layouts).length) deck.layouts = layouts;
  const sections = normalizeSections(raw.sections, slides);
  if (sections.length) deck.sections = sections;
  // Batch 12：页码显示 / 起始编号 / 自动放映（旧 deck 缺失即保持默认，不写空字段）。
  if (raw.showSlideNumbers === true) deck.showSlideNumbers = true;
  const slideNumberStart = normalizeSlideNumberStart(raw.slideNumberStart);
  if (slideNumberStart !== undefined) deck.slideNumberStart = slideNumberStart;
  const autoPlay = normalizeAutoPlay(raw.autoPlay);
  if (autoPlay) deck.autoPlay = autoPlay;
  // Batch 10：占位符文本重新继承母版样式；元素链接按页/全稿上限收紧并丢弃失效目标。
  applyPlaceholderInheritance(deck);
  enforceDeckLinkLimits(deck);
  return deck;
}

export function emptyDeck(theme: DeckTheme = DEFAULT_THEME): DeckContent {
  return { schema: SLIDES_SCHEMA, size: { ...DEFAULT_SIZE }, theme: normalizeTheme(theme), slides: [] };
}

// ------------------------------------------------------------------ 文本提取

export function paragraphText(paragraph: TextParagraph): string {
  return paragraph.runs.map((run) => run.text).join("");
}

export function textElementText(element: TextElement): string {
  return element.paragraphs.map(paragraphText).join("\n");
}

/** 元素的纯文本（表格按行、图表含标题与标签、组合递归拼接）——用于搜索与摘要。 */
export function elementText(element: SlideElement): string {
  switch (element.type) {
    case "text":
      return textElementText(element);
    case "table":
      return element.rows.map((row) => row.join(" | ")).join("\n");
    case "chart": {
      const labels = element.data.labels.join(" ");
      const series = element.data.series.map((item) => `${item.name}: ${item.values.join(", ")}`).join("; ");
      return [element.title ?? "", labels, series].filter(Boolean).join("\n");
    }
    case "group":
      return element.children.map(elementText).filter((text) => text.trim().length > 0).join("\n");
    case "image":
      return "";
    case "shape":
      return element.text ?? "";
    default:
      return "";
  }
}

export function slideText(slide: Slide): string {
  const parts = slide.elements.map(elementText).filter((text) => text.trim().length > 0);
  return parts.join("\n");
}

/** 全稿文本：标题行 + 每页文本 + 备注，写进 text_content 供列表预览与搜索。 */
export function deckText(deck: DeckContent, max = MAX_TEXT_CONTENT): string {
  const lines: string[] = [];
  deck.slides.forEach((slide, index) => {
    const body = slideText(slide).trim();
    if (body) lines.push(`第 ${index + 1} 页\n${body}`);
    if (slide.notes.trim()) lines.push(`备注：${slide.notes.trim()}`);
  });
  return lines.join("\n").slice(0, max);
}

export function deckPreview(deck: DeckContent, max = 120): string {
  const text = deck.slides
    .map((slide) => slideText(slide))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, max);
}

/** 从元素树里找第一行文本（组合递归查找）。 */
export function firstElementText(element: SlideElement): string {
  if (element.type === "text") {
    const first = textElementText(element)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    return first ?? "";
  }
  if (element.type === "group") {
    for (const child of element.children) {
      const first = firstElementText(child);
      if (first) return first;
    }
  }
  return "";
}

/** 从内容推断标题（新建时未给 title 用第一页第一行）。 */
export function deckTitleFromContent(deck: DeckContent): string {
  for (const slide of deck.slides) {
    for (const element of slide.elements) {
      const first = firstElementText(element);
      if (first) return first.slice(0, 80);
    }
  }
  return "";
}

// ---------------------------------------------------------------- 文本替换

export function replaceInString(value: string, find: string, replace: string): { value: string; count: number } {
  if (!find || !value.includes(find)) return { value, count: 0 };
  const parts = value.split(find);
  return { value: parts.join(replace), count: parts.length - 1 };
}

/** 在单个元素树内替换文本（组合递归），返回替换次数。 */
function replaceElementText(element: SlideElement, needle: string, replacement: string): number {
  let count = 0;
  if (element.type === "text") {
    for (const paragraph of element.paragraphs) {
      for (const run of paragraph.runs) {
        const result = replaceInString(run.text, needle, replacement);
        run.text = result.value;
        count += result.count;
      }
    }
  } else if (element.type === "table") {
    element.rows = element.rows.map((row) =>
      row.map((cell) => {
        const result = replaceInString(cell, needle, replacement);
        count += result.count;
        return result.value;
      }),
    );
  } else if (element.type === "chart") {
    if (element.title) {
      const result = replaceInString(element.title, needle, replacement);
      element.title = result.value;
      count += result.count;
    }
    element.data.labels = element.data.labels.map((label) => {
      const result = replaceInString(label, needle, replacement);
      count += result.count;
      return result.value;
    });
    for (const series of element.data.series) {
      const result = replaceInString(series.name, needle, replacement);
      series.name = result.value;
      count += result.count;
    }
  } else if (element.type === "shape" && element.text) {
    const result = replaceInString(element.text, needle, replacement);
    element.text = result.value;
    count += result.count;
  } else if (element.type === "group") {
    for (const child of element.children) count += replaceElementText(child, needle, replacement);
  }
  return count;
}

/** 全稿替换文本（正文 runs / 表格单元格 / 图表标题与标签 / 备注 / 组合内元素），返回替换次数。 */
export function replaceDeckText(deck: DeckContent, find: string, replace: string): number {
  const needle = rawText(find, 200);
  if (!needle) return 0;
  const replacement = rawText(replace, 2_000);
  let count = 0;
  for (const slide of deck.slides) {
    for (const element of slide.elements) count += replaceElementText(element, needle, replacement);
    const notes = replaceInString(slide.notes, needle, replacement);
    if (notes.count) {
      slide.notes = notes.value.slice(0, MAX_NOTES);
      count += notes.count;
    }
  }
  return count;
}

// ------------------------------------------------- 组合 / 元素树工具（导出复用）

/** 按 z 渲染顺序把组合展开成叶子元素（PPTX 导出保持视觉一致）。 */
export function flattenElements(elements: SlideElement[]): SlideElement[] {
  const ordered = [...elements].sort((a, b) => a.z - b.z);
  const flat: SlideElement[] = [];
  for (const element of ordered) {
    if (element.type === "group") flat.push(...flattenElements(element.children));
    else flat.push(element);
  }
  return flat;
}

/** 元素树里的元素总数（组合的子元素也计入，列表/详情 meta 用）。 */
export function countElements(elements: SlideElement[]): number {
  let total = 0;
  for (const element of elements) {
    total += 1;
    if (element.type === "group") total += countElements(element.children);
  }
  return total;
}

/** 元素树的最大组合嵌套层数（叶子为 0，顶层组合为 1）。 */
export function groupDepthOf(element: SlideElement): number {
  if (element.type !== "group") return 0;
  return 1 + element.children.reduce((max, child) => Math.max(max, groupDepthOf(child)), 0);
}

export interface ElementTransform {
  sx?: number;
  sy?: number;
  dx?: number;
  dy?: number;
  originX?: number;
  originY?: number;
  /** 是否同步缩放字号/描边（画布 / 组合缩放为 true，纯位置移动时为 false 更省事）。 */
  scaleText?: boolean;
}

/**
 * 对元素树做几何变换：以 (originX, originY) 为锚点缩放 sx/sy，再整体位移 dx/dy。
 * 组合的子元素使用绝对坐标，因此递归应用同一变换即可。
 */
export function transformElement(element: SlideElement, transform: ElementTransform): SlideElement {
  const sx = transform.sx ?? 1;
  const sy = transform.sy ?? 1;
  const dx = transform.dx ?? 0;
  const dy = transform.dy ?? 0;
  const originX = transform.originX ?? 0;
  const originY = transform.originY ?? 0;
  const scaleText = transform.scaleText !== false;
  const next = cloneJson(element);
  const scale = Math.min(sx, sy);
  const mapBox = (box: Box): void => {
    box.x = round2(originX + (box.x - originX) * sx + dx);
    box.y = round2(originY + (box.y - originY) * sy + dy);
    box.w = Math.max(16, round2(box.w * sx));
    box.h = Math.max(16, round2(box.h * sy));
  };
  mapBox(next);
  if (next.type === "text" && scaleText) {
    for (const paragraph of next.paragraphs) {
      for (const run of paragraph.runs) {
        if (run.size !== undefined) run.size = Math.max(6, Math.min(200, round2(run.size * scale)));
      }
      if (paragraph.spaceBefore !== undefined) paragraph.spaceBefore = round2(paragraph.spaceBefore * scale);
      if (paragraph.spaceAfter !== undefined) paragraph.spaceAfter = round2(paragraph.spaceAfter * scale);
    }
    if (next.style?.padding !== undefined) next.style.padding = round2(next.style.padding * scale);
  } else if (next.type === "shape" && scaleText) {
    next.strokeWidth = round2(next.strokeWidth * scale);
    next.radius = round2(next.radius * scale);
    if (next.fontSize !== undefined) next.fontSize = Math.max(8, Math.min(120, round2(next.fontSize * scale)));
  } else if (next.type === "table" && scaleText && next.style?.fontSize !== undefined) {
    next.style.fontSize = Math.max(6, Math.min(72, round2(next.style.fontSize * scale)));
  } else if (next.type === "group") {
    next.children = (element as GroupElement).children.map((child) => transformElement(child, transform));
  }
  return next;
}

/** 深拷贝单个元素并递归分配新 id（复制组合、复制整页/整稿时使用）。 */
export function cloneElementDeep(element: SlideElement, usedIds: Set<string> = new Set<string>()): SlideElement {
  const copy = cloneJson(element);
  let id = uid("el");
  while (usedIds.has(id)) id = uid("el");
  usedIds.add(id);
  copy.id = id;
  if (copy.type === "group") copy.children = copy.children.map((child) => cloneElementDeep(child, usedIds));
  return copy;
}

// ---------------------------------------------------------------- 深拷贝

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 复制一页幻灯片并为所有元素（含组合子元素）分配新 id（单页复制用）。 */
export function cloneSlide(slide: Slide): Slide {
  const copy = cloneJson(slide);
  copy.id = uid("sl");
  const used = new Set<string>();
  copy.elements = copy.elements.map((element) => cloneElementDeep(element, used));
  return copy;
}

/** 深拷贝整份演示；默认重新分配所有 slide/element id，避免副本与原稿共享 id。 */
export function cloneDeck(deck: DeckContent, options: { newIds?: boolean } = {}): DeckContent {
  const originalSlideIds = deck.slides.map((slide) => slide.id);
  const copy = cloneJson(deck);
  if (options.newIds !== false) {
    copy.slides = copy.slides.map((slide) => {
      slide.id = uid("sl");
      const used = new Set<string>();
      slide.elements = slide.elements.map((element) => cloneElementDeep(element, used));
      return slide;
    });
    // Batch 4：分节引用同步到新页 id（副本里节结构不变、仍按原页序）。
    if (copy.sections) {
      const idMap = new Map(originalSlideIds.map((id, index) => [id, copy.slides[index]?.id ?? id]));
      for (const section of copy.sections) {
        section.slideIds = section.slideIds.map((id) => idMap.get(id) ?? "").filter((id): id is string => Boolean(id));
      }
    }
  }
  return copy;
}

/** 演示列表/详情响应里的 meta。 */
export function deckMeta(deck: DeckContent): Record<string, unknown> {
  const hidden = deck.slides.filter((slide) => slide.hidden === true).length;
  return {
    slides: deck.slides.length,
    // Batch 11：隐藏页数量（放映 / 打印 / HTML 导出会跳过）。
    hidden,
    // Batch 15：自定义版式数量（列表 / slides_get_deck 摘要用）。
    customLayouts: Object.keys(deck.customLayouts ?? {}).length,
    // Batch 12：页码显示 / 起始编号与自动放映默认设置（列表与 slides_get_deck 摘要用）。
    slideNumbers: deckShowSlideNumbers(deck),
    slideNumberStart: deckSlideNumberStart(deck),
    ...(deck.autoPlay ? { autoPlay: { ...deck.autoPlay } } : {}),
    theme: deck.theme.name,
    width: deck.size.width,
    height: deck.size.height,
    ratio: sizeRatioLabel(deck.size),
    elements: deck.slides.reduce((sum, slide) => sum + countElements(slide.elements), 0),
  };
}

/** 尺寸的简写（"16:9" / "4:3" / "16:10" / "1280×720"），用于列表与工具输出。 */
export function sizeRatioLabel(size: DeckSize): string {
  const preset = SIZE_PRESETS.find((item) => item.width === size.width && item.height === size.height);
  return preset?.id ?? `${size.width}×${size.height}`;
}
