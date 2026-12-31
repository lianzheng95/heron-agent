/**
 * 在线演示 AI 助手（Batch 8 / v0.23.0）。
 *
 * 复用 Heron 已配置的模型（与 `server/apps/docs/ai.ts` / `server/apps/sheets/ai.ts`
 * 同一套解析方式：`getModels` / `resolveModel` / `store.hasApiKey` / `hasProviderEnv`），
 * 提供四类演示任务：
 *   - outline     —— 主题/背景 + 期望页数 → 结构化大纲（标题 + 要点 + 版式）；
 *   - notes       —— 当前页标题/要点/已有备注 → 3–5 句演讲备注；
 *   - designTips  —— 当前页元素摘要 → 3–6 条设计改进建议；
 *   - summary     —— 整稿页标题列表 → 整稿摘要 + 三条改进建议。
 *
 * 设计约束：
 *   - 纯函数 `buildSlidesAiPrompt` / `parseSlidesOutline` / `cleanAiOutput` /
 *     `resolveOutlinePageCount` / `slideContextForAi` / `deckSlidesForAi` 可单测；
 *     模型调用通过可注入的 `runner` 隔离，测试不触网；
 *   - outline 的模型输出由服务端**容错解析**为结构化 `slides`（非 JSON 时提取 JSON
 *     数组；仍失败返回 `ai_bad_output`，HTTP 502）；
 *   - 输入合计 ≤20k 字符、temperature 0.2、30s 超时；未配置模型 / 参数非法 /
 *     上游失败都返回中文错误（不抛异常），HTTP 层据此返回 400 / 502；
 *   - 本模块只读 store / deck 与入参，不写数据库、不推进 revision。
 */
import { HeronAgent } from "../../harness.js";
import type { Store } from "../../store.js";
import { cleanText, intValue } from "../util.js";
import { LAYOUT_LABELS } from "./layouts.js";
import {
  CHART_TYPE_LABELS,
  MAX_NOTES,
  SHAPE_LABELS,
  SLIDE_LAYOUTS,
  firstElementText,
  textElementText,
  type DeckContent,
  type Slide,
  type SlideElement,
  type SlideLayout,
} from "./model.js";

/**
 * `pi.ts` / `providers.ts` 必须惰性加载：它们会拉起 connector / plugin registry，
 * 而 registry 又静态引用了 office app 的 manifest；本模块若静态 import 会闭合该
 * 循环，导致 gateway / plugin 测试在初始化时报 "BUILTIN_PLUGINS before initialization"。
 */
type PiModule = typeof import("../../pi.js");
type ProvidersModule = typeof import("../../providers.js");

/** 支持的 AI 动作（与前端动作按钮一一对应）。 */
export const SLIDES_AI_ACTIONS = ["outline", "notes", "designTips", "summary"] as const;
export type SlidesAiAction = (typeof SLIDES_AI_ACTIONS)[number];

/** 动作的中文名（错误提示 / 文档共用）。 */
export const SLIDES_AI_ACTION_LABELS: Record<SlidesAiAction, string> = {
  outline: "生成大纲",
  notes: "演讲备注",
  designTips: "设计建议",
  summary: "整稿摘要",
};

/** 输入给模型的合计字符上限（主题 + 页标题列表 + 元素摘要 + 指令）。 */
export const MAX_AI_INPUT_CHARS = 20_000;
/** 返回结果字符上限（避免异常模型输出撑爆前端面板）。 */
export const MAX_AI_OUTPUT_CHARS = 20_000;
/** 单次调用超时（毫秒）。 */
export const SLIDES_AI_TIMEOUT_MS = 30_000;
/** 低 temperature：演示策划/改稿类任务追求稳定、少发散。 */
export const SLIDES_AI_TEMPERATURE = 0.2;
/** 自定义指令字符上限。 */
export const MAX_AI_INSTRUCTION = 500;
/** 大纲主题 / 背景描述字符上限。 */
export const MAX_AI_TOPIC = 200;
/** 大纲页数：默认 8 页，允许 1–20 页。 */
export const DEFAULT_AI_OUTLINE_PAGES = 8;
export const MIN_AI_OUTLINE_PAGES = 1;
export const MAX_AI_OUTLINE_PAGES = 20;
/** 单页大纲标题 / 要点上限。 */
export const MAX_AI_OUTLINE_TITLE = 200;
export const MAX_AI_OUTLINE_BULLETS = 10;
export const MAX_AI_OUTLINE_BULLET_CHARS = 200;
/** 整稿摘要最多送 60 页的页标题，避免超长演示把提示词撑爆。 */
export const MAX_AI_SUMMARY_SLIDES = 60;
/** 设计建议里最多列出 24 个元素。 */
export const MAX_AI_ELEMENT_LINES = 24;

/** 未配置模型时的统一中文提示（HTTP 400 `ai_unavailable`）。 */
export const SLIDES_AI_UNAVAILABLE_MESSAGE =
  "未配置可用的模型：请先在「设置 → 模型」里选择服务商并填写 API Key，然后再使用演示 AI 助手。";

export type SlidesAiFailureCode =
  | "ai_unavailable"
  | "ai_bad_action"
  | "ai_bad_slide"
  | "ai_empty"
  | "ai_bad_output"
  | "ai_failed"
  | "ai_timeout";

/** 大纲的一页（服务端已解析 + 归一化，前端可直接追加为新页面）。 */
export interface SlidesAiOutlinePage {
  title: string;
  bullets: string[];
  /** 已解析为合法版式 id；模型没给或非法时按页序补默认值。 */
  layout: SlideLayout;
}

export type SlidesAiResult =
  | { ok: true; action: SlidesAiAction; text: string; model: string; slides?: SlidesAiOutlinePage[] }
  | { ok: false; code: SlidesAiFailureCode; error: string };

/** 超时哨兵：与其它失败区分，返回「超时」中文错误。 */
export class SlidesAiTimeoutError extends Error {
  constructor() {
    super("slides ai timeout");
    this.name = "SlidesAiTimeoutError";
  }
}

/** 构造好的提示词（系统 + 用户），同时暴露给单测。 */
export interface SlidesAiPrompt {
  system: string;
  user: string;
}

/** 可注入的模型执行器：测试用 fake runner 覆盖成功 / 失败 / 畸形输出，避免真实网络调用。 */
export type SlidesAiRunner = (prompt: { system: string; user: string; temperature: number }) => Promise<string>;

/** 当前页上下文（由 route 从 deck 现算，前端不传 deck 正文）。 */
export interface SlidesAiSlideContext {
  /** 0-based 页序。 */
  index: number;
  total: number;
  layout: string;
  title: string;
  bullets: string[];
  notes: string;
  elementCount: number;
  /** 元素摘要行（类型 / 文本摘要 / 位置尺寸），供设计建议使用。 */
  elements: string[];
}

/** 整稿摘要用的页面摘要（页标题 + 少量要点）。 */
export interface SlidesAiDeckSlide {
  index: number;
  layout: string;
  title: string;
  bullets: string[];
}

/** `runSlidesAi` 入参：服务端从 deck 现算好上下文后传入。 */
export interface SlidesAiRunInput {
  action?: unknown;
  /** 演示标题（deck item.title）。 */
  deckTitle?: unknown;
  /** outline：主题 / 背景描述。 */
  topic?: unknown;
  /** outline：期望页数。 */
  pages?: unknown;
  /** outline：页数上限（与 pages 同时给出时取较小值）。 */
  maxPages?: unknown;
  /** notes / designTips：当前页上下文。 */
  slide?: unknown;
  /** summary：整稿页面摘要列表。 */
  slides?: unknown;
  instruction?: unknown;
}

/**
 * 仅供测试注入的默认执行器：生产环境不调用（HTTP 路由使用真实模型）。
 * 测试通过它覆盖 outline 成功 / 畸形 JSON / 上游失败等路径，保证不触网。
 */
let injectedRunner: SlidesAiRunner | undefined;

/** 测试注入 fake runner；传 undefined 恢复真实模型解析。 */
export function setSlidesAiRunner(runner: SlidesAiRunner | undefined): void {
  injectedRunner = runner;
}

/** 把任意输入收敛成合法动作；未知值返回 undefined（HTTP 层转 400）。 */
export function normalizeSlidesAiAction(value: unknown): SlidesAiAction | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  return (SLIDES_AI_ACTIONS as readonly string[]).includes(text) ? (text as SlidesAiAction) : undefined;
}

// ---------------------------------------------------------------- deck 上下文

function excerpt(text: string, max = 40): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

/** 页标题：第一段文本的首行；没有文本元素时退回第一个元素里的文本。 */
export function slideTitleOf(slide: Slide): string {
  const textLines = slideTextLines(slide);
  if (textLines.length) return textLines[0].slice(0, MAX_AI_OUTLINE_TITLE);
  for (const element of slide.elements) {
    const first = firstElementText(element);
    if (first) return first.slice(0, MAX_AI_OUTLINE_TITLE);
  }
  return "";
}

/** 页内文本行（按元素顺序，标题行在第一位）。 */
function slideTextLines(slide: Slide): string[] {
  const lines: string[] = [];
  for (const element of slide.elements) {
    if (element.type !== "text") continue;
    for (const line of textElementText(element).split(/\r?\n/)) {
      const text = line.trim();
      if (text) lines.push(text);
    }
  }
  return lines;
}

/** 页内要点（标题行之后的文本行，最多 8 条）。 */
export function slideBulletsOf(slide: Slide): string[] {
  return slideTextLines(slide).slice(1, 9);
}

/** 元素的中文摘要（设计建议提示词用）。 */
export function elementAiLabel(element: SlideElement): string {
  switch (element.type) {
    case "text": {
      const text = excerpt(textElementText(element) || firstElementText(element), 40);
      return text ? `文本「${text}」` : "文本（空）";
    }
    case "image": {
      const mask = element.mask && element.mask !== "rect" ? `，${element.mask === "circle" ? "圆形" : "圆角"}蒙版` : "";
      return `图片${mask}${element.crop ? "（已裁剪）" : ""}`;
    }
    case "shape":
      return `形状（${SHAPE_LABELS[element.shape] ?? element.shape}）`;
    case "table":
      return `表格 ${element.rows.length} 行 × ${Math.max(0, ...element.rows.map((row) => row.length))} 列`;
    case "chart":
      return `图表（${CHART_TYPE_LABELS[element.chartType] ?? element.chartType}${element.title ? `：${excerpt(element.title, 30)}` : ""}）`;
    case "group":
      return `组合（${element.children.length} 个子元素）`;
    default:
      return "元素";
  }
}

/** 当前页元素摘要行（最多 24 个，含位置尺寸；纯函数、可直接单测）。 */
export function slideElementLines(slide: Slide): string[] {
  return slide.elements.slice(0, MAX_AI_ELEMENT_LINES).map((element, index) => {
    const box = `(${Math.round(element.x)}, ${Math.round(element.y)}) ${Math.round(element.w)}×${Math.round(element.h)}`;
    return `${index + 1}. ${elementAiLabel(element)}，位置 ${box}`;
  });
}

/** 元素类型统计文案（「文本 2 个、图片 1 个」）。 */
export function slideElementStatsText(slide: Slide): string {
  const counts = new Map<string, number>();
  for (const element of slide.elements) {
    const label =
      element.type === "text"
        ? "文本"
        : element.type === "image"
          ? "图片"
          : element.type === "shape"
            ? "形状"
            : element.type === "table"
              ? "表格"
              : element.type === "chart"
                ? "图表"
                : "组合";
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const parts = [...counts.entries()].map(([label, count]) => `${label} ${count} 个`);
  return parts.length ? parts.join("、") : "无元素";
}

/** 从 deck 生成当前页上下文（route 调用；纯函数）。 */
export function slideContextForAi(deck: DeckContent, slideIndex: number): SlidesAiSlideContext {
  const index = intValue(slideIndex, 0, 0, Math.max(0, deck.slides.length - 1));
  const slide = deck.slides[index];
  if (!slide) {
    return {
      index,
      total: deck.slides.length,
      layout: "blank",
      title: "",
      bullets: [],
      notes: "",
      elementCount: 0,
      elements: [],
    };
  }
  return {
    index,
    total: deck.slides.length,
    layout: slide.layout,
    title: slideTitleOf(slide),
    bullets: slideBulletsOf(slide),
    notes: cleanText(slide.notes, MAX_NOTES),
    elementCount: slide.elements.length,
    elements: slideElementLines(slide),
  };
}

/** 从 deck 生成整稿页面摘要列表（summary 动作；纯函数）。 */
export function deckSlidesForAi(deck: DeckContent): SlidesAiDeckSlide[] {
  return deck.slides.slice(0, MAX_AI_SUMMARY_SLIDES).map((slide, index) => ({
    index,
    layout: slide.layout,
    title: slideTitleOf(slide),
    bullets: slideBulletsOf(slide).slice(0, 3),
  }));
}

function normalizeStringList(value: unknown, maxItems: number, maxChars: number): string[] {
  const raw = typeof value === "string" ? value.split(/\r?\n/) : Array.isArray(value) ? value : [];
  const items: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const text = cleanText(item, maxChars);
    if (text) items.push(text);
    if (items.length >= maxItems) break;
  }
  return items;
}

/** 归一化 route 传来的当前页上下文（容忍旧/不完整字段）。 */
function normalizeSlideContext(value: unknown): SlidesAiSlideContext | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  return {
    index: intValue(record.index, 0, 0, 10_000),
    total: intValue(record.total, 1, 1, 10_000),
    layout: cleanText(record.layout, 40) || "blank",
    title: cleanText(record.title, MAX_AI_OUTLINE_TITLE),
    bullets: normalizeStringList(record.bullets, 10, MAX_AI_OUTLINE_BULLET_CHARS),
    notes: cleanText(record.notes, MAX_NOTES),
    elementCount: intValue(record.elementCount, 0, 0, 10_000),
    elements: normalizeStringList(record.elements, MAX_AI_ELEMENT_LINES, 200),
  };
}

function normalizeDeckSlides(value: unknown): SlidesAiDeckSlide[] {
  if (!Array.isArray(value)) return [];
  const slides: SlidesAiDeckSlide[] = [];
  for (const raw of value.slice(0, MAX_AI_SUMMARY_SLIDES)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    slides.push({
      index: intValue(record.index, slides.length, 0, 10_000),
      layout: cleanText(record.layout, 40) || "blank",
      title: cleanText(record.title, MAX_AI_OUTLINE_TITLE),
      bullets: normalizeStringList(record.bullets, 3, MAX_AI_OUTLINE_BULLET_CHARS),
    });
  }
  return slides;
}

/** 期望页数：pages 为主、maxPages 封顶，非法值回退默认 8（1–20）。 */
export function resolveOutlinePageCount(pages?: unknown, maxPages?: unknown): number {
  const cap = intValue(maxPages, MAX_AI_OUTLINE_PAGES, MIN_AI_OUTLINE_PAGES, MAX_AI_OUTLINE_PAGES);
  const wanted = intValue(pages, Math.min(DEFAULT_AI_OUTLINE_PAGES, cap), MIN_AI_OUTLINE_PAGES, MAX_AI_OUTLINE_PAGES);
  return Math.min(wanted, cap);
}

/** 版式中文名（提示词里给模型可读的枚举说明）。 */
function layoutMenu(): string {
  return SLIDE_LAYOUTS.map((layout) => `${layout}（${LAYOUT_LABELS[layout]}）`).join(" / ");
}

// ------------------------------------------------------------------ prompt

const SYSTEM_BASE = [
  "你是一名专业的中文演示文稿（PPT）策划与设计助手，服务于一款在线幻灯片编辑器。",
  "要求：",
  "- 只输出最终结果，不要解释你的推理过程，不要重复用户的要求。",
  "- 使用简体中文；保留用户给出的专有名词与数字，不要编造不存在的数据。",
  "- 建议必须具体可执行，避免空泛套话。",
].join("\n");

const ACTION_SYSTEM: Record<SlidesAiAction, string> = {
  outline:
    "任务：根据主题与期望页数生成演示大纲。只输出一个 JSON 数组（不要代码围栏、不要任何解释文字）。" +
    '每项格式：{"title":"页标题","bullets":["要点1","要点2"],"layout":"title_content"}。' +
    "第一页用 title 做封面，其余页常用 title_content；需要双栏/对比/引用/章节/图文时分别用 two_column/comparison/quote/section/image_title。" +
    "每页 2–5 条要点，每条不超过 40 字。",
  notes:
    "任务：为当前页写演讲者备注。结合页标题、要点与已有备注，输出 3–5 句简体中文口语化讲稿；" +
    "不要序号、不要标题、不要 Markdown，总长不超过 400 字。",
  designTips:
    "任务：检查当前页的版式、文字与元素，输出 3–6 条中文设计改进建议。用 Markdown 无序列表，每条一行，" +
    "指出具体问题（如文字过密、层级不清、留白不足、图表缺少标题/单位、配色对比不足）并给出可执行做法。",
  summary:
    "任务：总结整份演示。先输出一段不超过 150 字的整体摘要，再用 Markdown 无序列表给出 3 条改进建议" +
    "（结构、信息密度、视觉呈现等角度），不要重复页标题列表。",
};

function pushList(lines: string[], title: string, items: string[]): void {
  if (!items.length) return;
  lines.push(title);
  for (const item of items) lines.push(`- ${item}`);
}

/**
 * 构造演示 AI 提示词（纯函数）。
 * - 缺失动作按 outline 处理；
 * - outline 必须有主题（否则 undefined → 400 `ai_empty`）；
 * - notes / designTips 必须有当前页上下文；
 * - summary 必须有页面列表；
 * - 用户消息硬截断到 20k 字符。
 */
export function buildSlidesAiPrompt(input: SlidesAiRunInput): SlidesAiPrompt | undefined {
  const action = normalizeSlidesAiAction(input.action) ?? "outline";
  const deckTitle = cleanText(input.deckTitle, 200) || "未命名演示";
  const instruction = cleanText(input.instruction, MAX_AI_INSTRUCTION);
  const parts: string[] = [];

  if (action === "outline") {
    const topic = cleanText(input.topic, MAX_AI_TOPIC);
    if (!topic) return undefined;
    const count = resolveOutlinePageCount(input.pages, input.maxPages);
    parts.push(`演示主题：${topic}`, `期望页数：${count} 页`);
    if (instruction) parts.push(`额外要求：${instruction}`);
    return { system: `${SYSTEM_BASE}\n${ACTION_SYSTEM[action]}`, user: parts.join("\n").slice(0, MAX_AI_INPUT_CHARS) };
  }

  if (action === "notes" || action === "designTips") {
    const slide = normalizeSlideContext(input.slide);
    if (!slide) return undefined;
    parts.push(`演示：${deckTitle}`);
    parts.push(`当前页：第 ${slide.index + 1} / ${Math.max(slide.total, slide.index + 1)} 页（版式：${LAYOUT_LABELS[slide.layout as SlideLayout] ?? slide.layout}）`);
    parts.push(`页标题：${slide.title || "（无标题）"}`);
    pushList(parts, "页内文字：", slide.bullets.length ? slide.bullets : ["（无正文）"]);
    if (action === "notes") {
      parts.push(`已有备注：${slide.notes ? slide.notes : "无"}`);
    } else {
      parts.push(`元素统计：${slide.elementCount ? `${slide.elementCount} 个元素` : "无元素"}`);
      if (slide.elements.length) {
        parts.push("元素列表（序号. 类型，位置尺寸）：");
        for (const line of slide.elements.slice(0, MAX_AI_ELEMENT_LINES)) parts.push(line);
      }
    }
    if (instruction) parts.push(`额外要求：${instruction}`);
    return { system: `${SYSTEM_BASE}\n${ACTION_SYSTEM[action]}`, user: parts.join("\n").slice(0, MAX_AI_INPUT_CHARS) };
  }

  // summary
  const slides = normalizeDeckSlides(input.slides);
  if (!slides.length) return undefined;
  parts.push(`演示：${deckTitle}`, `总页数：${slides.length}`);
  parts.push("页面列表：");
  for (const slide of slides) {
    const bullets = slide.bullets.length ? ` —— ${slide.bullets.join("；")}` : "";
    parts.push(`${slide.index + 1}. ${slide.title || "（无标题）"}（${LAYOUT_LABELS[slide.layout as SlideLayout] ?? slide.layout}）${bullets}`);
  }
  if (instruction) parts.push(`额外要求：${instruction}`);
  return { system: `${SYSTEM_BASE}\n${ACTION_SYSTEM[action]}`, user: parts.join("\n").slice(0, MAX_AI_INPUT_CHARS) };
}

// ------------------------------------------------------------------ output

/**
 * 清洗模型输出（纯函数）：去 BOM / CRLF、去掉整体代码围栏、「好的，以下是…：」引导句、
 * 折叠多余空行，最后截断到 20k 字符。
 */
export function cleanAiOutput(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  const fenced = /^```[A-Za-z0-9_+.-]*\n([\s\S]*?)\n?```$/.exec(text);
  if (fenced) text = fenced[1].trim();
  const leadIn = /^(好的|当然|没问题|以下是|这是|如下|可以)[^\n]{0,40}[:：]\s*\n/.exec(text);
  if (leadIn) text = text.slice(leadIn[0].length).trim();
  text = text.replace(/\n{3,}/g, "\n\n").replace(/[ \t]+\n/g, "\n").trim();
  return text.slice(0, MAX_AI_OUTPUT_CHARS);
}

/** 找到第一个括号配平的 JSON 数组文本（跳过字符串里的括号与转义）。 */
function extractJsonArray(text: string): string | undefined {
  const start = text.indexOf("[");
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "[") depth += 1;
    else if (char === "]") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return undefined;
}

/** 尝试把解析出的 JSON 值收敛成「页对象数组」。 */
function outlineItemsOf(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  for (const key of ["slides", "pages", "outline", "items"]) {
    const candidate = record[key];
    if (Array.isArray(candidate)) return candidate;
  }
  return undefined;
}

function parseJsonLoose(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** 版式：显式合法 id / 中文名优先；缺省按页序补（第一页封面、其余标题和内容）。 */
function resolveOutlineLayout(value: unknown, pageIndex: number): SlideLayout {
  const text = cleanText(value, 40);
  if (text) {
    if ((SLIDE_LAYOUTS as readonly string[]).includes(text)) return text as SlideLayout;
    const byLabel = (Object.entries(LAYOUT_LABELS) as Array<[SlideLayout, string]>).find(([, label]) => label === text);
    if (byLabel) return byLabel[0];
  }
  return pageIndex === 0 ? "title" : "title_content";
}

function normalizeOutlineBullets(value: unknown): string[] {
  const raw =
    typeof value === "string"
      ? value.split(/\r?\n|(?<=[；;])/)
      : Array.isArray(value)
        ? value
        : [];
  const bullets: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const text = cleanText(item, MAX_AI_OUTLINE_BULLET_CHARS).replace(/^[-*+•·]\s*/, "");
    if (text) bullets.push(text);
    if (bullets.length >= MAX_AI_OUTLINE_BULLETS) break;
  }
  return bullets;
}

function normalizeOutlineItems(items: unknown[]): SlidesAiOutlinePage[] {
  const pages: SlidesAiOutlinePage[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const rawTitle = record.title ?? record.heading ?? record.pageTitle ?? record.name;
    const bullets = normalizeOutlineBullets(record.bullets ?? record.points ?? record.items ?? record.content);
    // 标题与要点都为空的条目没有信息量，直接跳过（避免模型输出 `[{}]` 被当成一页封面）。
    const title = cleanText(rawTitle, MAX_AI_OUTLINE_TITLE) || (bullets.length ? (pages.length === 0 ? "封面" : `第 ${pages.length + 1} 页`) : "");
    if (!title) continue;
    pages.push({ title, bullets, layout: resolveOutlineLayout(record.layout ?? record.slideLayout, pages.length) });
    if (pages.length >= MAX_AI_OUTLINE_PAGES) break;
  }
  return pages;
}

/**
 * 容错解析大纲（纯函数）：
 *   1. 直接 JSON 解析（数组，或 `{slides:[…]}` / `{pages:[…]}` 对象）；
 *   2. 失败时从文本里提取第一个括号配平的 JSON 数组（容忍前后解释文字 / 代码围栏）；
 *   3. 再失败返回 undefined（HTTP 502 `ai_bad_output`）。
 * 每页会清洗标题 / 要点，并把版式解析为合法 id。
 */
export function parseSlidesOutline(raw: unknown): SlidesAiOutlinePage[] | undefined {
  const direct = outlineItemsOf(raw);
  if (direct) {
    const pages = normalizeOutlineItems(direct);
    return pages.length ? pages : undefined;
  }
  if (typeof raw !== "string") return undefined;
  const text = cleanAiOutput(raw);
  if (!text) return undefined;
  const parsed = parseJsonLoose(text);
  const fromJson = outlineItemsOf(parsed);
  if (fromJson) {
    const pages = normalizeOutlineItems(fromJson);
    if (pages.length) return pages;
  }
  const arrayText = extractJsonArray(text);
  if (arrayText) {
    const parsedArray = parseJsonLoose(arrayText);
    const items = outlineItemsOf(parsedArray);
    if (items) {
      const pages = normalizeOutlineItems(items);
      if (pages.length) return pages;
    }
  }
  // 最后一招：容忍模型输出「单个对象数组但被拆行/带注释」之外的最常见形态——
  // 逐行 `{"title":…}` JSON Lines。
  const lines = text
    .split("\n")
    .map((line) => line.trim().replace(/,$/, ""))
    .filter((line) => line.startsWith("{") && line.endsWith("}"));
  if (lines.length) {
    const objects: unknown[] = [];
    for (const line of lines) {
      const value = parseJsonLoose(line);
      if (value && typeof value === "object") objects.push(value);
    }
    const pages = normalizeOutlineItems(objects);
    if (pages.length) return pages;
  }
  return undefined;
}

/** 把结构化大纲格式化成可读文本（HTTP `text` 字段 / 复制 / 前端预览共用）。 */
export function formatOutlineText(pages: readonly SlidesAiOutlinePage[]): string {
  return pages
    .map((page, index) => {
      const bulletText = page.bullets.map((bullet) => `   - ${bullet}`).join("\n");
      return `${index + 1}. ${page.title}（${LAYOUT_LABELS[page.layout] ?? page.layout}）${bulletText ? `\n${bulletText}` : ""}`;
    })
    .join("\n")
    .slice(0, MAX_AI_OUTPUT_CHARS);
}

// ------------------------------------------------------------------ runtime

interface ResolvedSlidesAiModel {
  models: ReturnType<PiModule["getModels"]>;
  model: ReturnType<PiModule["resolveModel"]>;
  pi: PiModule;
  label: string;
}

/**
 * 解析 store 里配置的模型；未配置 Key / 无可用模型返回 undefined。
 * 与 onboarding-llm 一样优先看 `hasApiKey`，再兜底 `hasProviderEnv` / `apiKeyFor`。
 */
async function resolveSlidesAiModel(store: Store): Promise<ResolvedSlidesAiModel | undefined> {
  try {
    const settings = store.getSettings();
    if (!store.hasApiKey(settings.provider)) return undefined;
    const [providers, pi] = await Promise.all([import("../../providers.js"), import("../../pi.js")]);
    const hasEnv = (providers as ProvidersModule).hasProviderEnv(settings.provider);
    if (!hasEnv && !store.apiKeyFor(settings.provider)) return undefined;
    const models = pi.getModels();
    const model = pi.resolveModel(models, settings.provider, settings.model);
    return {
      models,
      model,
      pi,
      label: String(settings.model || (model as { id?: unknown }).id || "model"),
    };
  } catch {
    return undefined;
  }
}

/**
 * 默认执行器：一次 Agent 调用（无工具），收集 assistant 文本。
 * temperature 通过 `onPayload` 注入请求体；Gemini 的 temperature 在 generationConfig 里，
 * 检测到就跳过（低温度是「尽量」，不是功能正确性前提）。
 */
function createAgentRunner(store: Store, resolved: ResolvedSlidesAiModel): SlidesAiRunner {
  return async ({ system, user, temperature }) => {
    const agent = new HeronAgent({
      initialState: {
        systemPrompt: system,
        model: resolved.model,
        tools: [],
        thinkingLevel: "off",
      },
      streamFn: resolved.models.streamSimple.bind(resolved.models),
      getApiKey: (provider: string) => store.apiKeyFor(provider),
      onPayload: (payload: unknown) => {
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
        const record = payload as Record<string, unknown>;
        if ("generationConfig" in record || "temperature" in record) return undefined;
        return { ...record, temperature };
      },
    });
    let text = "";
    agent.subscribe((event: { type?: string; message?: { role?: string } }) => {
      if (event?.type === "message_end" && event.message?.role === "assistant") {
        text = resolved.pi.extractAssistantText(event.message);
      }
    });
    // 超时计时器必须在成功路径上清理，否则 30s 后迟到的 reject 会变成
    // unhandledRejection（Node 15+ 默认终止进程）。
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        agent.prompt(user),
        new Promise((_, reject) => {
          timer = setTimeout(() => { agent.abort(); reject(new SlidesAiTimeoutError()); }, SLIDES_AI_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return text;
  };
}

function failure(code: SlidesAiFailureCode, error: string): SlidesAiResult {
  return { ok: false, code, error };
}

/**
 * 执行一次演示 AI 任务。
 *
 * @param store 用来读取 provider/model 配置与 API Key（不写库）
 * @param input action + deck 上下文（主题 / 当前页 / 页列表 / 指令）
 * @param runner 可选执行器；测试注入 fake runner 时不做配置检查、不触网
 */
export async function runSlidesAi(
  store: Store,
  input: SlidesAiRunInput,
  runner?: SlidesAiRunner,
): Promise<SlidesAiResult> {
  const action = normalizeSlidesAiAction(input.action);
  if (!action) {
    return failure(
      "ai_bad_action",
      `未知的 AI 动作「${cleanText(input.action, 40) || "空"}」，支持：生成大纲 / 演讲备注 / 设计建议 / 整稿摘要。`,
    );
  }
  const prompt = buildSlidesAiPrompt({ ...input, action });
  if (!prompt) {
    if (action === "outline") {
      return failure("ai_empty", "主题不能为空：请先输入演示主题或背景描述，再生成大纲。");
    }
    if (action === "notes" || action === "designTips") {
      return failure("ai_empty", "没有可处理的页面：请先打开一页幻灯片，或刷新演示后重试。");
    }
    return failure("ai_empty", "没有可总结的页面：请先创建幻灯片，再使用整稿摘要。");
  }
  let execute = runner ?? injectedRunner;
  if (!execute) {
    const resolved = await resolveSlidesAiModel(store);
    if (!resolved) return failure("ai_unavailable", SLIDES_AI_UNAVAILABLE_MESSAGE);
    execute = createAgentRunner(store, resolved);
  }
  const model = cleanText(store.getSettings().model, 120) || "configured-model";
  try {
    const raw = await execute({ ...prompt, temperature: SLIDES_AI_TEMPERATURE });
    const text = cleanAiOutput(raw);
    if (!text) return failure("ai_failed", "AI 没有返回任何内容，请稍后重试。");
    if (action === "outline") {
      const slides = parseSlidesOutline(raw);
      if (!slides) {
        return failure(
          "ai_bad_output",
          "AI 返回的大纲不是可解析的 JSON：请重试，或在主题里补充更明确的页数与结构要求。",
        );
      }
      return { ok: true, action, text: formatOutlineText(slides), slides, model };
    }
    return { ok: true, action, text, model };
  } catch (error) {
    if (error instanceof SlidesAiTimeoutError) {
      return failure("ai_timeout", "AI 生成超时（30 秒），请稍后重试或减少页数/内容。");
    }
    const message = error instanceof Error ? error.message : String(error);
    return failure("ai_failed", `AI 生成失败：${message.slice(0, 160)}，请稍后重试。`);
  }
}
