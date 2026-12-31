/**
 * 在线演示——Agent 工具（插件 `office_slides`，共 27 个 slides_* 工具）。
 *
 * 工具直接调用服务层，因此和 HTTP 路由共享同一套校验、事务与错误信息。
 * 注意：工具 spec 会进入每次聊天/worker 的 prompt，description 与字段说明
 * 保持精简（description ≤ 90 字、字段说明 ≤ 30 字），复杂细节放在 ability
 * 文档与工具返回文本里。
 *
 * 乐观并发（Round 5）：读工具（slides_list / slides_search / slides_get_deck）
 * 输出 `版本 N`；高风险写工具接受可选 `expectedRevision`，过期时返回中文
 * isError（「内容已在别处更新」+ 当前版本），Agent 重新读取后再重试即可。
 *
 * Batch 15：新增 `slides_manage_layout`（自定义版式 list/create/delete，26 → 27 个），
 * `slides_update_layout.layoutId` 同时接受内置版式与 `custom:<slug>`。
 *
 * Batch 16：`slides_export` 新增 `printTheme`（color / gray / dark，HTML 打印主题），
 * 工具数仍为 27；校验走服务端 `print.ts` 的 `validatePrintOptions`（非法回退 color）。
 */
import { officeDb } from "../db.js";
import {observeOfficeCreation} from "../revision.js";
import {exportBasename,writeExportFile} from "../docs/export.js";
import { cleanText, intValue, objectBody } from "../util.js";
import { RevisionConflictError, parseExpectedRevision } from "../revision.js";
import type { OfficeDb } from "../db.js";
import type { PluginToolContext, PluginToolDef, ToolExecutionResult } from "../../plugins/types.js";
import { LAYOUT_LABELS, TRANSITION_LABELS, layoutStyleSummary, listThemes } from "./layouts.js";
import { SLIDE_TEMPLATES } from "./templates.js";
import {
  SlidesError,
  addElements,
  addSlide,
  addSlideComment,
  clearElementAnimation,
  createCustomLayout,
  createDeck,
  customLayoutLabel,
  deleteCustomLayout,
  deleteDeck,
  deleteElement,
  deleteSlide,
  deleteSlideComment,
  duplicateDeck,
  duplicateSlide,
  getDeckDetail,
  groupElements,
  importPptxDeck,
  listDecks,
  listSlideComments,
  replaceText,
  reorderSlides,
  resetLayout,
  restoreDeck,
  searchDecks,
  setElementAnimation,
  trashDeck,
  ungroupElements,
  updateDeck,
  updateElement,
  updateLayout,
  updateSlide,
  updateSlideComment,
} from "./service.js";
import { buildHtml, buildPptx, collectPptxWarnings } from "./export.js";
import { PRINT_THEMES, PRINT_THEME_DEFAULT, PRINT_THEME_LABELS, validatePrintOptions } from "./print.js";
import {
  ANIMATION_TYPES,
  CHART_TYPES,
  MAX_CHART_LABELS,
  MAX_CHART_SERIES,
  inferElementType,
  DEFAULT_AUTO_PLAY_INTERVAL,
  PLACEHOLDER_ROLE_LABELS,
  SHAPE_KINDS,
  SLIDE_LAYOUTS,
  animationGroupOf,
  animationSummary,
  commentAttachmentsLabel,
  deckMeta,
  deckSlideNumberStart,
  linkSummary,
  sizeRatioLabel,
  textElementText,
  type CommentAttachment,
  type DeckContent,
  type SlideLayoutId,
} from "./model.js";

function text(body: string, isError = false): ToolExecutionResult {
  return { content: [{ type: "text", text: body }], isError };
}

function fail(error: unknown): ToolExecutionResult {
  // 乐观并发冲突：告诉 Agent「已在别处更新」与当前版本，先重新读取再改。
  if (error instanceof RevisionConflictError) {
    return text(
      `内容已在别处更新（你的版本 ${error.expected}，当前版本 ${error.actual}）。本次写入未生效，请先用 slides_get_deck 重新读取最新内容，再带上 expectedRevision=${error.actual} 重试。`,
      true,
    );
  }
  if (error instanceof SlidesError) return text(error.message, true);
  return text(`演示操作失败：${error instanceof Error ? error.message : String(error)}`, true);
}

function dbOf(context: PluginToolContext): OfficeDb {
  return officeDb(context.store);
}

/** 工具的可选并发保护参数：body 或 headers 不适用于工具，直接取 args。 */
function expectedOf(args: Record<string, unknown>): number | undefined {
  return parseExpectedRevision(args.expectedRevision);
}

function revisionLine(revision: number | undefined): string {
  return typeof revision === "number" ? `（新版本 ${revision}，可作下次写入的 expectedRevision）` : "";
}

function requireId(args: Record<string, unknown>, key: string): string {
  const value = cleanText(args[key], 80);
  if (!value) throw new SlidesError(`缺少 ${key}`, 400, "bad_request");
  return value;
}

function deckLine(item: { id: string; title: string; meta?: Record<string, unknown>; updatedAt: string; revision?: number }): string {
  const pages = typeof item.meta?.slides === "number" ? item.meta.slides : 0;
  const theme = typeof item.meta?.theme === "string" ? `，主题 ${item.meta.theme}` : "";
  const version = typeof item.revision === "number" ? `，版本 ${item.revision}` : "";
  return `- 「${item.title}」（id：${item.id}，${pages} 页${theme}${version}，更新于 ${item.updatedAt}）`;
}

function slideHeading(deck: DeckContent, index: number): string {
  const slide = deck.slides[index];
  if (!slide) return "";
  for (const element of slide.elements) {
    if (element.type !== "text") continue;
    const first = textElementText(element).split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    if (first) return first.slice(0, 40);
  }
  return "";
}

// --------------------------------------------------------------- JSON Schema

const LAYOUT_IDS = Object.keys(LAYOUT_LABELS);
const TRANSITION_IDS = Object.keys(TRANSITION_LABELS);
const THEME_NAMES = listThemes().map((theme) => theme.name);
const TEMPLATE_IDS = SLIDE_TEMPLATES.map((template) => template.id);
const ANIMATION_TYPE_IDS = [...ANIMATION_TYPES];

const DECK_ID = { type: "string", description: "演示 id（sld_…）" };
const SLIDE_ID = { type: "string", description: "幻灯片 id（sl_…）" };
const ELEMENT_ID = { type: "string", description: "元素 id（el_…）" };
/** 可选乐观并发参数：与 slides_get_deck 返回的版本号比对，过期则拒绝写入。 */
const EXPECTED_REVISION = { type: "number", description: "期望版本号，防覆盖" };
/**
 * Batch 13：评论图片附件参数 —— 图片 URL 数组（≤4 张，单张 ≤5MB，仅 png/jpeg/webp/gif）。
 * URL 用 `/api/office/files/<name>.<ext>`（编辑器上传后的地址），也接受图片 data URL
 * （服务层会先落盘再规范化）。
 */
const COMMENT_ATTACHMENTS_PARAM = {
  type: "array",
  description: "可选：图片 URL 数组（≤4）",
  items: { type: "string" },
};

const ELEMENT_SCHEMA = {
  type: "object",
  description: "画布元素，坐标为像素",
  properties: {
    type: { type: "string", enum: ["text", "image", "shape", "table", "chart"] },
    x: { type: "number" },
    y: { type: "number" },
    w: { type: "number" },
    h: { type: "number" },
    text: { type: "string" },
    src: { type: "string" },
    fit: { type: "string", enum: ["cover", "contain"] },
    mask: { type: "string", enum: ["rect", "rounded", "circle"], description: "图片蒙版" },
    crop: { type: "object", description: "图片四边裁剪百分比" },
    shape: { type: "string", enum: [...SHAPE_KINDS], description: "形状（32 种）" },
    fill: { type: "string" },
    stroke: { type: "string" },
    rows: { type: "array", items: { type: "array", items: { type: "string" } } },
    header: { type: "boolean" },
    colWidths: { type: "array", items: { type: "number" }, description: "表格列宽（px 权重）" },
    merges: { type: "array", items: { type: "object" }, description: "表格合并单元格" },
    style: { type: "object", description: "表格/文本样式" },
    chartType: { type: "string", enum: [...CHART_TYPES], description: "图表类型" },
    data: { type: "object", description: "图表数据（labels/series）" },
    title: { type: "string" },
    legend: { type: "boolean", description: "图表显示图例" },
    dataLabels: { type: "boolean", description: "图表显示数值标签" },
    colors: { type: "array", items: { type: "string" }, description: "图表调色板" },
    xAxisTitle: { type: "string", description: "图表 X 轴标题" },
    yAxisTitle: { type: "string", description: "图表 Y 轴标题" },
    link: {
      type: "object",
      description: "元素链接（跳页或网址）",
      properties: {
        kind: { type: "string", enum: ["slide", "url"], description: "链接类型" },
        slideId: { type: "string", description: "目标页 slideId" },
        url: { type: "string", description: "http(s) 网址" },
      },
      required: ["kind"],
    },
    locked: { type: "boolean", description: "锁定元素（仅编辑保护）" },
  },
} as const;

const SLIDE_SPEC_SCHEMA = {
  type: "object",
  description: "一页的版式与初始内容；layout 决定元素排布",
  properties: {
    layout: { type: "string", enum: LAYOUT_IDS },
    title: { type: "string" },
    subtitle: { type: "string" },
    bullets: { type: "array", items: { type: "string" } },
    notes: { type: "string" },
    image: { type: "string" },
    elements: { type: "array", items: { type: "object" }, description: "追加元素（表格/图表）" },
  },
} as const;

const THEME_OBJECT_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string" },
    background: { type: "string" },
    textColor: { type: "string" },
    accent: { type: "string" },
    accent2: { type: "string" },
    fontFamily: { type: "string" },
    surface: { type: "string" },
  },
  required: ["name"],
} as const;

const BACKGROUND_SCHEMA = {
  description: "颜色或背景对象",
  oneOf: [{ type: "string" }, { type: "object" }],
} as const;

/**
 * 元素动画对象（进入 / 强调 / 退出三组；组合只作用于组本身）。描述保持精简以控制 spec 预算。
 * Batch 14：新增 `startMode`（after/with，之后/同时），复用既有 slides_set_animation。
 */
const ANIMATION_SCHEMA = {
  type: "object",
  description: "元素动画（进入/强调/退出）",
  properties: {
    type: { type: "string", enum: ANIMATION_TYPE_IDS, description: "动画类型" },
    direction: { type: "string", enum: ["left", "right", "up", "down"], description: "滑入/滑出方向" },
    durationMs: { type: "number", description: "时长 100–5000ms" },
    delayMs: { type: "number", description: "延迟 0–10000ms" },
    order: { type: "number", description: "播放顺序 0–200" },
    startMode: { type: "string", enum: ["after", "with"], description: "之后/同时播放" },
  },
  required: ["type"],
} as const;

/** 布局（母版）样式对象：背景 + 标题/正文文字样式 + 强调色，字段均可局部更新。 */
const LAYOUT_TITLE_SCHEMA = {
  type: "object",
  description: "标题样式",
  properties: {
    fontSize: { type: "number", description: "字号 6–200" },
    color: { type: "string" },
    bold: { type: "boolean" },
    align: { type: "string", enum: ["left", "center", "right"] },
  },
} as const;

const LAYOUT_BODY_SCHEMA = {
  type: "object",
  description: "正文样式",
  properties: {
    fontSize: { type: "number", description: "字号 6–200" },
    color: { type: "string" },
    align: { type: "string", enum: ["left", "center", "right"] },
    lineHeight: { type: "number", description: "行高 0.6–4" },
  },
} as const;

/** Batch 10：占位符位置尺寸（960×540 设计画布 px；null 移除该角色）。 */
const LAYOUT_PLACEHOLDER_BOX_SCHEMA = {
  type: "object",
  description: "占位符 {x,y,w,h}",
  properties: {
    x: { type: "number", description: "x 0–960" },
    y: { type: "number", description: "y 0–540" },
    w: { type: "number", description: "宽 16–1920" },
    h: { type: "number", description: "高 16–1080" },
  },
} as const;

const LAYOUT_PLACEHOLDERS_SCHEMA = {
  type: "object",
  description: "占位符位置 title/body/footer",
  properties: {
    title: LAYOUT_PLACEHOLDER_BOX_SCHEMA,
    body: LAYOUT_PLACEHOLDER_BOX_SCHEMA,
    footer: LAYOUT_PLACEHOLDER_BOX_SCHEMA,
  },
} as const;

// ------------------------------------------------------------------ 工具实现

function toolList(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const items = listDecks(dbOf(context), {
    trashed: args.trashed === true,
    starred: args.starred === true,
    folderId: cleanText(args.folderId, 80) || undefined,
    limit: intValue(args.limit, 20, 1, 100),
  });
  if (!items.length) return text(args.trashed === true ? "回收站里没有匹配的演示文稿。" : "没有找到匹配的演示文稿。");
  const scope = args.trashed === true ? "回收站中的演示文稿" : "演示文稿";
  context.onOfficeTarget?.("slides");
  return text(`共有 ${items.length} 份${scope}：\n${items.map(deckLine).join("\n")}`);
}

function toolSearch(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const query = cleanText(args.query, 200);
  if (!query) return text("缺少 query", true);
  const hits = searchDecks(dbOf(context), query, intValue(args.limit, 10, 1, 50));
  if(hits.length)context.onOfficeTarget?.("slides");
  if (!hits.length) return text(`没有找到与「${query}」相关的演示文稿。`);
  return text(`找到 ${hits.length} 份与「${query}」相关的演示文稿：\n${hits.map((hit) => `${deckLine(hit)}${hit.snippet ? `\n   ${hit.snippet}` : ""}`).join("\n")}`);
}

// Resolve the data alias at the tool boundary, before any DB mutation. The
// stored deck, UI and export format have one canonical field, series.values.
function chartInput(element:unknown):unknown {
  const raw=objectBody(element);
  const type=inferElementType(raw);
  if(type==="group"&&Array.isArray(raw.children))return {...raw,children:raw.children.map(chartInput)};
  if(type!=="chart")return element;
  const data=objectBody(raw.data);
  const labels=data.labels;
  if(!Array.isArray(labels)||!labels.length||labels.length>MAX_CHART_LABELS||
    !Array.isArray(data.series)||!data.series.length||data.series.length>MAX_CHART_SERIES)
    throw new SlidesError("图表须包含 data.labels（1–"+MAX_CHART_LABELS+" 项）和 data.series（1–"+MAX_CHART_SERIES+" 组），每组提供 values。",400,"bad_request");
  const series=data.series.map((item,i)=>{
    const {data:alias,values:canonical,...other}=objectBody(item);
    const values=canonical===undefined?alias:canonical;
    if((canonical!==undefined&&alias!==undefined&&JSON.stringify(canonical)!==JSON.stringify(alias))||
       !Array.isArray(values)||values.length!==labels.length||
       !values.every(n=>(typeof n==="number"||typeof n==="string"&&n.trim()!=="")&&Number.isFinite(Number(n))))
      throw new SlidesError("图表第 "+(i+1)+" 组请只用 values 提供 "+labels.length+" 个有限数值，与 labels 逐项对应。",400,"bad_request");
    return {...other,values:values.map(Number)};
  });
  return {...raw,data:{...data,series}};
}

function chartPreview(data:unknown){
  const compact=JSON.stringify(data);
  return compact.length<=720?compact:compact.slice(0,720)+"…（截断）";
}

function toolCreate(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const created = createDeck(dbOf(context), {
    title: cleanText(args.title, 200),
    theme: args.theme,
    template: args.template,
    slides: Array.isArray(args.slides)?args.slides.map(input=>{
      const slide=objectBody(input);
      return Array.isArray(slide.elements)?{...slide,elements:slide.elements.map(chartInput)}:input;
    }):args.slides,
    folderId: args.folderId,
    starred: args.starred,
  });
  observeOfficeCreation(dbOf(context),"office_slides",created.id,created.item.revision);
  const ids = created.deck.slides.map(
    (slide, index) => `${index + 1}. [${slide.layout}] ${slide.id}${slideHeading(created.deck, index) ? ` · ${slideHeading(created.deck, index)}` : ""}`,
  );
  return text(
    `已创建演示「${created.item.title}」（id：${created.id}，${created.deck.slides.length} 页，主题：${created.deck.theme.name}）。${created.item.folderId?"云空间 folderId="+created.item.folderId:""}\n${ids.join("\n")}\n下一步可用 slides_add_elements 补充图表/表格，或 slides_export 导出 PPTX。`,
  );
}

function toolImportPptx(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const imported = importPptxDeck(dbOf(context), {
    pptxBase64: args.pptxBase64,
    title: args.title,
    folderId: args.folderId,
  });
  const size = imported.deck.size;
  const stats = imported.stats;
  const lines = [
    `已导入 PPTX 为在线演示「${imported.item.title}」（id：${imported.id}，${imported.deck.slides.length} 页，画布 ${size.width}×${size.height}）。`,
    `已还原：切换 ${stats.transitions} 处 / 动画 ${stats.animations} 个 / 分节 ${stats.sections} 个。`,
  ];
  if (imported.warnings.length) {
    lines.push(`有 ${imported.warnings.length} 条警告：`);
    for (const warning of imported.warnings.slice(0, 10)) lines.push(`- ${warning}`);
    if (imported.warnings.length > 10) lines.push("- …（仅显示前 10 条，完整列表见导入接口返回）");
  } else {
    lines.push("没有跳过项；可用 slides_get_deck 查看每页元素与动画，或 slides_export 导出为 PPTX。");
  }
  return text(lines.join("\n"));
}

function toolGetDeck(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const detail = getDeckDetail(dbOf(context), requireId(args, "deckId"));
  const meta = deckMeta(detail.deck);
  const maxSlides = intValue(args.maxSlides, 40, 1, 300);
  const lines: string[] = [
    `演示「${detail.item.title}」（id：${detail.item.id}，版本 ${detail.item.revision}）`,
    `主题：${detail.deck.theme.name} · ${detail.deck.size.width}×${detail.deck.size.height}（${sizeRatioLabel(detail.deck.size)}） · ${meta.slides} 页 · ${meta.elements} 个元素 · 收藏：${detail.item.starred ? "是" : "否"}`,
    `更新时间：${detail.item.updatedAt}`,
  ];
  const layoutEntries = Object.entries(detail.deck.layouts ?? {});
  if (layoutEntries.length) {
    lines.push(
      `已自定义母版布局（${layoutEntries.length} 个）：${layoutEntries
        .map(([id, style]) => `${LAYOUT_LABELS[id as keyof typeof LAYOUT_LABELS] ?? id}=${layoutStyleSummary(style)}`)
        .join("；")}`,
    );
  }
  // Batch 15：自定义版式摘要（key / 名称 / 基于版式 / 已配置样式）。
  const customLayouts = Object.entries(detail.deck.customLayouts ?? {});
  if (customLayouts.length) {
    lines.push(
      `自定义版式（${customLayouts.length} 个）：${customLayouts
        .map(([key, layout]) => `${layout.name}（${key}，基于「${LAYOUT_LABELS[layout.base]}」）`)
        .join("；")}`,
    );
  }
  // Batch 4：分节摘要（节只是数据，不新增工具；前端/整稿 PATCH 维护）。
  if (detail.deck.sections?.length) {
    lines.push(
      `分节（${detail.deck.sections.length} 个）：${detail.deck.sections
        .map((section) => `${section.name}（${section.slideIds.length} 页）`)
        .join("；")}`,
    );
  }
  // Batch 11：隐藏页摘要（放映 / 打印 / HTML 导出默认跳过；PPTX 导出为隐藏页）。
  const hiddenPages = detail.deck.slides
    .map((slide, index) => ({ slide, index }))
    .filter((entry) => entry.slide.hidden === true);
  if (hiddenPages.length) {
    lines.push(
      `隐藏页（${hiddenPages.length} 页）：${hiddenPages.map((entry) => `第 ${entry.index + 1} 页`).join("、")}（放映 / 打印 / HTML 导出默认跳过，PPTX 导出为隐藏页）`,
    );
  }
  // Batch 12：页码显示与自动放映设置（deck 级字段，编辑器「放映与页码」面板整稿 PATCH 维护）。
  const numberStart = deckSlideNumberStart(detail.deck);
  const autoPlay = detail.deck.autoPlay;
  lines.push(
    `页码：${detail.deck.showSlideNumbers === true ? `显示（起始 ${numberStart}）` : "关闭"}${
      autoPlay
        ? ` · 自动放映：${autoPlay.enabledByDefault === true ? "默认开启" : "默认关闭"} · ${autoPlay.intervalSec ?? DEFAULT_AUTO_PLAY_INTERVAL} 秒/页 · ${
            autoPlay.loop === false ? "仅播一次" : "循环"
          }`
        : " · 自动放映：未设置（默认关闭 / 5 秒/页 / 循环）"
    }`,
  );
  detail.deck.slides.slice(0, maxSlides).forEach((slide, index) => {
    const elements = slide.elements
      .slice(0, 20)
      .map((element) => {
        const label =
          element.type === "group"
            ? `组合（${element.children.length} 个元素）`
            : element.type === "text"
              ? textElementText(element).replace(/\s+/g, " ").slice(0, 40)
              : element.type==="chart"
                ? chartPreview(element.data)
                : element.type;
        const anim = element.animation ? ` ⚡${element.animation.type}#${element.animation.order + 1}` : "";
        // Batch 10：占位符标记与元素链接摘要（Agent 能读到，便于后续修改/校验）。
        const placeholder =
          element.type === "text" && element.placeholder ? ` 〔${PLACEHOLDER_ROLE_LABELS[element.placeholder]}〕` : "";
        const link = element.link ? ` 🔗${linkSummary(element.link, detail.deck.slides)}` : "";
        return `   - ${element.type} ${element.id} @(${Math.round(element.x)},${Math.round(element.y)}) ${Math.round(element.w)}×${Math.round(element.h)}${label ? `：${label}` : ""}${placeholder}${link}${anim}`;
      })
      .join("\n");
    lines.push(
      `${index + 1}. [${customLayoutLabel(detail.deck, slide.layout)}] ${slide.id}（${slide.elements.length} 个顶层元素${slide.notes ? "，有备注" : ""}${slide.hidden ? "，已隐藏" : ""}）${slideHeading(detail.deck, index) ? ` · ${slideHeading(detail.deck, index)}` : ""}${elements ? `\n${elements}` : ""}`,
    );
  });
  if (detail.deck.slides.length > maxSlides) lines.push(`…（只显示前 ${maxSlides} 页，共 ${detail.deck.slides.length} 页）`);
  return text(lines.join("\n"));
}

function toolAddSlide(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const deckId = requireId(args, "deckId");
  const body = objectBody(args);
  const added = addSlide(dbOf(context), deckId, {
    layout: body.layout,
    title: body.title,
    subtitle: body.subtitle,
    bullets: body.bullets,
    notes: body.notes,
    background: body.background,
    transition: body.transition,
    image: body.image,
    leftTitle: body.leftTitle,
    rightTitle: body.rightTitle,
    leftBullets: body.leftBullets,
    rightBullets: body.rightBullets,
    elements: Array.isArray(body.elements) ? body.elements.map(chartInput) : undefined,
    index: body.index,
    copyFrom: body.copyFrom,
  }, expectedOf(args));
  return text(
    `已新增第 ${added.index + 1} 页（slideId：${added.slide.id}，版式：${customLayoutLabel(added.deck, added.slide.layout)}，共 ${added.deck.slides.length} 页）${revisionLine(added.revision)}。`,
  );
}

function toolUpdateSlide(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const deckId = requireId(args, "deckId");
  const slideId = requireId(args, "slideId");
  const body = objectBody(args);
  const updated = updateSlide(dbOf(context), deckId, slideId, {
    layout: body.layout,
    background: body.background,
    notes: body.notes,
    transition: body.transition,
    index: body.index,
    // Batch 11：隐藏 / 显示该页（放映、打印、HTML 导出跳过）。
    hidden: body.hidden,
  }, expectedOf(args));
  const hiddenNote = updated.slide.hidden ? "，已隐藏（放映/打印/HTML 导出会跳过）" : "";
  return text(`已更新第 ${updated.index + 1} 页（slideId：${slideId}，版式：${customLayoutLabel(updated.deck, updated.slide.layout)}，共 ${updated.deck.slides.length} 页）${hiddenNote}${revisionLine(updated.revision)}。`);
}

function toolUpdateLayout(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const deckId = requireId(args, "deckId");
  const layoutId = cleanText(args.layoutId, 60);
  if (!layoutId) return text("缺少 layoutId（内置版式 id，如 title_content，或自定义版式 custom:<slug>）", true);
  const db = dbOf(context);
  // Batch 15：label 可能是自定义版式的展示名（从 deck 里读）。
  const label = (() => {
    const detail = getDeckDetail(db, deckId);
    return customLayoutLabel(detail.deck, layoutId as SlideLayoutId);
  })();
  if (args.reset === true) {
    const result = resetLayout(db, deckId, layoutId, expectedOf(args));
    return text(
      `已重置版式「${label}」的布局默认样式，该版式的页面回到主题默认外观${revisionLine(result.revision)}。`,
    );
  }
  const patch: Record<string, unknown> = {};
  for (const key of ["background", "titleStyle", "bodyStyle", "accentColor", "placeholders", "footerText", "name"] as const) {
    if (args[key] !== undefined) patch[key] = args[key];
  }
  if (!Object.keys(patch).length) {
    return text("缺少要更新的布局字段：background / titleStyle / bodyStyle / accentColor / placeholders / footerText / name；重置请传 reset:true。", true);
  }
  const result = updateLayout(db, deckId, layoutId, patch, expectedOf(args));
  return text(
    `已更新版式「${label}」的母版样式：${result.layoutSummary}${revisionLine(result.revision)}。新建/切换为该版式的页面会继承这些默认样式与占位符位置；页面自定义的背景与字号优先。`,
  );
}

/**
 * Batch 15：自定义版式管理（list / create / delete）。
 * - `create`：从 base 内置版式克隆样式/占位符，key 可选（缺省自动生成 `custom:lay_…`）；
 * - `delete`：删除自定义版式，使用它的页面回退到 base 版式；内置版式不可删除；
 * - `list`：列出自定义版式（名称 / key / 基础版式 / 使用页数）。
 */
function toolManageLayout(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const deckId = requireId(args, "deckId");
  const db = dbOf(context);
  const action = cleanText(args.action, 20).toLowerCase() || "list";
  if (action === "list") {
    const detail = getDeckDetail(db, deckId);
    const entries = Object.entries(detail.deck.customLayouts ?? {});
    if (!entries.length) {
      return text(`演示 ${deckId} 还没有自定义版式。可用 action:"create" 从 8 个内置版式之一创建（如 {"name":"封面蓝","base":"title"}）。`);
    }
    const usage = new Map<string, number>();
    for (const slide of detail.deck.slides) usage.set(slide.layout, (usage.get(slide.layout) ?? 0) + 1);
    const lines = entries.map(
      ([key, layout]) =>
        `- 「${layout.name}」（key：${key}，基于「${LAYOUT_LABELS[layout.base]}」，使用 ${usage.get(key) ?? 0} 页）`,
    );
    return text(`共有 ${entries.length} 个自定义版式：\n${lines.join("\n")}\n版式的样式可用 slides_update_layout 修改（background/accentColor 跟随基础版式）。`);
  }
  if (action === "create") {
    const created = createCustomLayout(
      db,
      deckId,
      { key: args.key ?? args.layoutId, name: args.name, base: args.base ?? args.baseLayout },
      expectedOf(args),
    );
    return text(
      `已创建自定义版式「${created.customLayout.name}」（key：${created.layoutId}，基于「${LAYOUT_LABELS[created.customLayout.base]}」，${created.layoutSummary}）${revisionLine(created.revision)}。新增 / 切换页面时 layout 传 ${created.layoutId} 即可使用。`,
    );
  }
  if (action === "delete") {
    const key = cleanText(args.key ?? args.layoutId, 60);
    if (!key) return text("删除自定义版式需要 key（custom:<slug>）", true);
    const deleted = deleteCustomLayout(db, deckId, key, expectedOf(args));
    const fallback = deleted.fallbackSlideIds.length
      ? `使用它的 ${deleted.fallbackSlideIds.length} 页已回退到「${LAYOUT_LABELS[deleted.base]}」（内容保留）`
      : "没有页面使用它";
    return text(`已删除自定义版式「${deleted.name}」（${deleted.layoutId}）：${fallback}${revisionLine(deleted.revision)}。`);
  }
  return text('缺少或无效的 action：list / create / delete', true);
}

function toolDeleteSlide(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const deckId = requireId(args, "deckId");
  const slideId = requireId(args, "slideId");
  const result = deleteSlide(dbOf(context), deckId, slideId, expectedOf(args));
  return text(`已删除幻灯片 ${slideId}，当前共 ${result.deck.slides.length} 页${revisionLine(result.revision)}。`);
}

function toolReorderSlides(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const deckId = requireId(args, "deckId");
  const result = reorderSlides(dbOf(context), deckId, args.order, expectedOf(args));
  return text(`已重新排序，共 ${result.deck.slides.length} 页${revisionLine(result.revision)}。新顺序：${result.deck.slides.map((slide, index) => `${index + 1}.${slide.id}`).join(" → ")}`);
}

function toolAddElements(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const deckId = requireId(args, "deckId");
  const slideId = requireId(args, "slideId");
  const elements = Array.isArray(args.elements) ? args.elements : args.element !== undefined ? [args.element] : [];
  if (!elements.length) return text("缺少 elements（要添加的元素数组）", true);
  const result = addElements(dbOf(context), deckId, slideId, { elements:elements.map(chartInput) }, expectedOf(args));
  const lines = result.elements.map(
    (element) =>
      `- ${element.type} elementId：${element.id}，位置 (${Math.round(element.x)}, ${Math.round(element.y)})，尺寸 ${Math.round(element.w)}×${Math.round(element.h)}，层级 ${element.z}`,
  );
  return text(`已向幻灯片 ${slideId} 添加 ${result.elements.length} 个元素${revisionLine(result.revision)}：\n${lines.join("\n")}`);
}

function toolUpdateElement(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const deckId = requireId(args, "deckId");
  const slideId = requireId(args, "slideId");
  const elementId = requireId(args, "elementId");
  const rawPatch=objectBody(args.patch);
  const patch = rawPatch.data===undefined&&rawPatch.children===undefined ? rawPatch : objectBody(chartInput(rawPatch));
  // Batch 13：允许 `locked` 作为顶层便捷参数（与 patch.locked 等价）；两者冲突时以 patch 为准。
  if (args.locked !== undefined && patch.locked === undefined) patch.locked = args.locked;
  if (!Object.keys(patch).length) return text("缺少 patch（要修改的字段，如 {x,y,w,h,text}）或 locked", true);
  const updated = updateElement(dbOf(context), deckId, slideId, elementId, { patch }, expectedOf(args));
  const element = updated.element;
  const detail = element.type === "text" ? `文本：${textElementText(element).replace(/\s+/g, " ").slice(0, 60)}` : `${element.type} 元素`;
  // Batch 10：链接摘要（设置/清除都回显，Agent 可据此确认元素动作）。
  const linkInfo = element.link
    ? `，链接：${linkSummary(element.link, updated.deck.slides)}`
    : patch.link === null
      ? "，链接已清除"
      : "";
  // Batch 13：锁定状态回显（锁定后只能解锁，不能再改内容）。
  const lockInfo = element.locked ? "，已锁定（仅编辑保护：画布不可拖动/缩放/旋转/删除，放映与导出不受影响）" : "";
  return text(
    `已更新元素 ${elementId}（${detail}）。位置 (${Math.round(element.x)}, ${Math.round(element.y)})，尺寸 ${Math.round(element.w)}×${Math.round(element.h)}，旋转 ${element.rotation}°，层级 ${element.z}${linkInfo}${lockInfo}${revisionLine(updated.revision)}。`,
  );
}

function toolSetAnimation(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const deckId = requireId(args, "deckId");
  const slideId = requireId(args, "slideId");
  const elementId = requireId(args, "elementId");
  if (args.animation === undefined) {
    return text("缺少 animation：传动画对象（如 {type:\"fade\",durationMs:600}），传 null 清除动画。", true);
  }
  const raw = args.animation;
  const clearRequested =
    raw === null ||
    (typeof raw === "string" && ["none", "无", ""].includes(raw.trim().toLowerCase())) ||
    (typeof raw === "object" && raw !== null && (raw as Record<string, unknown>).type === "none");
  const result = clearRequested
    ? clearElementAnimation(dbOf(context), deckId, slideId, elementId, expectedOf(args))
    : setElementAnimation(dbOf(context), deckId, slideId, elementId, raw, expectedOf(args));
  if (clearRequested) return text(`已清除元素 ${elementId} 的动画${revisionLine(result.revision)}；该元素将随页面立即显示。`);
  const group = result.animation ? animationGroupOf(result.animation.type) : "enter";
  const groupLabel = group === "emphasis" ? "强调动画" : group === "exit" ? "退出动画" : "入场动画";
  return text(
    `已设置元素 ${elementId} 的${groupLabel}：${animationSummary(result.animation)}${revisionLine(result.revision)}。放映时按「进入→强调→退出」顺序播放；组合请对 group 元素设置（子元素不单独动画）。`,
  );
}

function toolGroupElements(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const deckId = requireId(args, "deckId");
  const slideId = requireId(args, "slideId");
  const result = groupElements(dbOf(context), deckId, slideId, args.elementIds ?? args.ids, expectedOf(args));
  const group = result.group;
  return text(
    `已把 ${group.children.length} 个元素组合成一个组合（groupId：${group.id}，位置 (${Math.round(group.x)}, ${Math.round(group.y)})，尺寸 ${Math.round(group.w)}×${Math.round(group.h)}）${revisionLine(result.revision)}。移动/缩放它会同步子元素，可用 slides_ungroup_elements 取消组合。`,
  );
}

function toolUngroupElements(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const deckId = requireId(args, "deckId");
  const slideId = requireId(args, "slideId");
  const result = ungroupElements(dbOf(context), deckId, slideId, args.groupId, expectedOf(args));
  return text(
    `已取消组合，拆分为 ${result.elements.length} 个独立元素${revisionLine(result.revision)}：${result.elements.map((element) => element.id).join("、")}。`,
  );
}

function toolDeleteElement(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const result = deleteElement(
    dbOf(context),
    requireId(args, "deckId"),
    requireId(args, "slideId"),
    requireId(args, "elementId"),
    expectedOf(args),
  );
  return text(`已删除元素 ${cleanText(args.elementId, 80)}${revisionLine(result.revision)}。`);
}

function toolSetTheme(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const updated = updateDeck(dbOf(context), requireId(args, "deckId"), { theme: args.theme }, expectedOf(args));
  return text(`已把演示主题切换为「${updated.deck.theme.name}」，全部 ${updated.deck.slides.length} 页同步生效${revisionLine(updated.revision)}。`);
}

function toolSetNotes(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const updated = updateSlide(
    dbOf(context),
    requireId(args, "deckId"),
    requireId(args, "slideId"),
    { notes: typeof args.notes === "string" ? args.notes : "" },
    expectedOf(args),
  );
  const notes = updated.slide.notes;
  return text(`已更新第 ${updated.index + 1} 页的演讲者备注（${notes.length} 字）${revisionLine(updated.revision)}。${notes ? `\n备注：${notes.slice(0, 200)}` : "（备注已清空）"}`);
}

/** 评论所在页的中文定位（第 N 页）。 */
function slidePositionLabel(deck: DeckContent, slideId: string): string {
  const index = deck.slides.findIndex((slide) => slide.id === slideId);
  return index >= 0 ? `第 ${index + 1} 页` : `页 ${slideId}`;
}

/** Batch 6：幻灯片 / 元素评论线程（action 分发到服务层）。 */
function toolComment(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const deckId = requireId(args, "deckId");
  const action = cleanText(args.action, 20).toLowerCase();
  const db = dbOf(context);
  if (!["list", "create", "reply", "resolve", "delete"].includes(action)) {
    return text("缺少或无效的 action：list / create / reply / resolve / delete", true);
  }
  if (action === "list") {
    const listed = listSlideComments(db, deckId, { slideId: args.slideId, resolved: args.resolved });
    if (!listed.comments.length) return text(`演示 ${deckId} 还没有评论。可用 action:"create" 按页/元素发表评论。`);
    const detail = getDeckDetail(db, deckId);
    const attachmentNote = (comment: { attachments?: readonly CommentAttachment[] }): string => {
      const label = commentAttachmentsLabel(comment.attachments);
      return label ? `（附件：${label}）` : "";
    };
    const lines: string[] = [];
    for (const thread of listed.comments) {
      lines.push(
        `- [${thread.id}] ${thread.resolved ? "✅ 已解决" : "💬 未解决"} ${slidePositionLabel(detail.deck, thread.slideId)}${thread.elementId ? ` 元素 ${thread.elementId}` : ""}${attachmentNote(thread)} · ${thread.author}（${thread.createdAt}）：${thread.body.replace(/\s+/g, " ").slice(0, 120)}`,
      );
      for (const reply of thread.replies) {
        lines.push(
          `    ↳ 回复 [${reply.id}] ${reply.author}${attachmentNote(reply)}：${reply.body.replace(/\s+/g, " ").slice(0, 100)}`,
        );
      }
    }
    return text(
      `共 ${listed.comments.length} 条评论线程（含 ${listed.replies} 条回复，未解决 ${listed.unresolvedRoots} 条）：\n${lines.join("\n")}`,
    );
  }
  if (action === "delete") {
    const commentId = cleanText(args.commentId, 80);
    if (!commentId) return text("缺少 commentId（要删除的评论 id）", true);
    const result = deleteSlideComment(db, deckId, commentId);
    return text(
      result.repliesDeleted > 0
        ? `已删除评论 ${commentId} 及其 ${result.repliesDeleted} 条回复。`
        : `已删除评论 ${commentId}。`,
    );
  }
  if (action === "resolve") {
    const commentId = cleanText(args.commentId, 80);
    if (!commentId) return text("缺少 commentId（要解决的评论 id）", true);
    const resolved = typeof args.resolved === "boolean" ? args.resolved : true;
    const result = updateSlideComment(db, deckId, commentId, { resolved });
    const detail = getDeckDetail(db, deckId);
    return text(
      `评论 ${commentId}（${slidePositionLabel(detail.deck, result.comment.slideId)}）已${result.comment.resolved ? "标记为已解决" : "重新打开"}。`,
    );
  }
  // create / reply
  const body = typeof args.body === "string" ? args.body : "";
  if (!body.trim()) return text("缺少 body（评论内容）", true);
  const parentId = cleanText(args.parentId, 80);
  if (action === "reply" && !parentId) return text("回复需要 parentId（根评论 id）", true);
  const created = addSlideComment(
    db,
    deckId,
    {
      slideId: args.slideId,
      elementId: args.elementId,
      body: args.body,
      parentId: action === "reply" ? parentId : undefined,
      author: args.author,
      attachments: args.attachments,
    },
    context.store,
  );
  const detail = getDeckDetail(db, deckId);
  const where = `${slidePositionLabel(detail.deck, created.comment.slideId)}${created.comment.elementId ? ` 元素 ${created.comment.elementId}` : ""}`;
  const attachmentText = commentAttachmentsLabel(created.comment.attachments);
  const attachmentNote = attachmentText ? `，图片附件 ${attachmentText}` : "";
  if (created.comment.parentId) {
    return text(
      `已回复根评论 ${created.comment.parentId}（回复 id：${created.comment.id}，${where}，作者：${created.comment.author}${attachmentNote}）。解决请用 action:"resolve" + 根评论 id。`,
    );
  }
  return text(
    `已发表评论（id：${created.comment.id}，${where}，作者：${created.comment.author}${attachmentNote}）。可用 action:"reply" 回复、action:"resolve" 解决。`,
  );
}

function toolReplaceText(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const find = typeof args.find === "string" ? args.find : "";
  const replace = typeof args.replace === "string" ? args.replace : "";
  const result = replaceText(dbOf(context), requireId(args, "deckId"), { find, replace }, expectedOf(args));
  if (!result.replaced) return text(`没有找到「${find}」，未做修改（当前版本 ${result.revision}）。`);
  return text(`已在演示中替换 ${result.replaced} 处「${find}」→「${replace}」${revisionLine(result.revision)}。`);
}

async function toolExport(context: PluginToolContext, args: Record<string, unknown>): Promise<ToolExecutionResult> {
  const deckId = requireId(args, "deckId");
  const format = cleanText(args.format, 20).toLowerCase() || "pptx";
  if (format !== "pptx" && format !== "html") return text("format 只支持 pptx 或 html", true);
  const detail = getDeckDetail(dbOf(context), deckId);
  const includeAnimations = args.includeAnimations !== false;
  const includeSections = args.includeSections !== false;
  // Batch 11：HTML 默认跳过隐藏页；includeHidden 可包含并标记（PPTX 始终包含隐藏页）。
  const includeHidden = args.includeHidden === true;
  // Batch 16：HTML 打印主题（color / gray / dark）；非法值回退 color，与 HTTP 导出同一套校验。
  const printOptions = validatePrintOptions({ theme: args.printTheme });
  const htmlPrintTheme = printOptions.options.theme;
  const warnings: string[] = format === "pptx" ? collectPptxWarnings(detail.deck) : [];
  const buffer =
    format === "pptx"
      ? await buildPptx(detail.deck, detail.item.title, { warnings, includeAnimations, includeSections })
      : Buffer.from(buildHtml(detail.deck, detail.item.title, { includeHidden, printTheme: htmlPrintTheme }), "utf8");
  const name=exportBasename(args.filename,format);
  const copy=!name&&format==="pptx"?context.saveRequestedCopy?.(deckId,detail.item.revision,buffer):undefined;
  const saved=name?writeExportFile(context.store,name,buffer).relativePath:copy?.relativePath;
  if(format==="pptx")context.onOfficeExport?.(deckId,detail.item.revision,"pptx",copy?.buffer??buffer,saved);
  const sizeKb = Math.max(1, Math.round(buffer.length / 1024));
  const hiddenCount = detail.deck.slides.filter((slide) => slide.hidden === true).length;
  const hiddenNote =
    format === "pptx"
      ? hiddenCount
        ? `\n隐藏页：${hiddenCount} 页写成 PowerPoint 隐藏页（show="0"，放映时跳过但内容保留）。`
        : ""
      : hiddenCount
        ? includeHidden
          ? `\n隐藏页：${hiddenCount} 页已包含并标记为隐藏页。`
          : `\n隐藏页：已跳过 ${hiddenCount} 页（需要包含请传 includeHidden:true）。`
        : "";
  const path = `/api/office/slides/${encodeURIComponent(deckId)}/export?format=${format}${
    format === "html" && htmlPrintTheme !== PRINT_THEME_DEFAULT ? `&printTheme=${htmlPrintTheme}` : ""
  }`;
  const postNote =
    format === "pptx"
      ? `\nPPTX 后处理：${includeAnimations ? "页面切换 + 元素动画已写入" : "已跳过页面切换/元素动画"}，${
          includeSections ? "分节已写入（PowerPoint 中可见）" : "已跳过分节"
        }。`
      : `\n打印主题：${PRINT_THEME_LABELS[htmlPrintTheme]}（HTML 的「打印」按钮 / @media print 生效）。`;
  const warningNote = warnings.length ? `\n警告：${[...new Set(warnings)].join("；")}` : "";
  return text(
    `已生成「${detail.item.title}」的 ${format.toUpperCase()}（${detail.deck.slides.length} 页，约 ${sizeKb} KB）。${saved?(copy?.reused?"已复用同版副本 ":"已保存副本 ")+saved+"。":""}${postNote}${hiddenNote}${warningNote}\n下载地址：GET ${path}（浏览器带当前用户身份访问即可；也可在演示编辑器点「导出」。）`,
  );
}

function toolDuplicate(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const copy = duplicateDeck(dbOf(context), requireId(args, "deckId"), expectedOf(args));
  return text(`已复制演示为「${copy.item.title}」（新 id：${copy.id}，${copy.deck.slides.length} 页，版本 1）。`);
}

function toolTrash(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const item = trashDeck(dbOf(context), requireId(args, "deckId"), expectedOf(args));
  return text(`已把「${item.title}」移入回收站（id：${item.id}，版本 ${item.revision}）。可用 slides_restore 恢复。`);
}

function toolRestore(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const restored = restoreDeck(dbOf(context), requireId(args, "deckId"), expectedOf(args));
  return text(`已从回收站恢复「${restored.item.title}」（id：${restored.item.id}，${restored.deck.slides.length} 页，版本 ${restored.revision}）。`);
}

function toolDelete(context: PluginToolContext, args: Record<string, unknown>): ToolExecutionResult {
  const deckId = requireId(args, "deckId");
  const force = args.force === undefined ? true : args.force === true;
  const result = deleteDeck(dbOf(context), deckId, force, expectedOf(args));
  if (result.trashed) return text(`已把演示 ${deckId} 移入回收站（未永久删除，版本 ${result.revision}）。如需彻底删除请传 force: true。`);
  return text(`已彻底删除演示 ${deckId}，不可恢复。`);
}

/** 27 个 slides_* 工具，manifest.ts 直接装配进 plugin。 */
export const SLIDES_TOOLS: PluginToolDef[] = [
  {
    name: "slides_list",
    label: "列出演示文稿",
    description: "列出演示文稿（可按回收站/收藏/文件夹过滤），返回标题、id、页数与主题。",
    risk: "read",
    parameters: {
      type: "object",
      properties: {
        trashed: { type: "boolean", description: "查看回收站" },
        starred: { type: "boolean", description: "只看收藏" },
        folderId: { type: "string", description: "云空间文件夹 id" },
        limit: { type: "number", description: "最多条数，默认 20" },
      },
    },
    execute(context, args) {
      try {
        return toolList(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_search",
    label: "搜索演示文稿",
    description: "按标题与正文关键词搜索演示，返回 id、页数与命中片段。",
    risk: "read",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索关键词" },
        limit: { type: "number", description: "最多条数，默认 10" },
      },
      required: ["query"],
    },
    execute(context, args) {
      try {
        return toolSearch(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_create",
    keywords: "创建在线演示 幻灯片",
    label: "新建演示文稿",
    description: "新建 16:9 演示：可用内置模板一键生成多页，或传 slides 逐页定义。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "标题" },
        theme: { type: "string", enum: THEME_NAMES },
        template: { type: "string", enum: TEMPLATE_IDS },
        folderId: { type: "string" },
        slides: { type: "array", items: SLIDE_SPEC_SCHEMA },
        starred: { type: "boolean" },
      },
    },
    execute(context, args) {
      try {
        return toolCreate(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_import_pptx",
    label: "导入 PPTX",
    description: "把 base64 编码的 PPTX 导入为在线演示，还原切换/动画/分节，返回页数与警告。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        pptxBase64: { type: "string", description: "PPTX 文件的 base64 内容" },
        title: { type: "string", description: "标题，默认取 PPTX 元数据/首页" },
        folderId: { type: "string", description: "云空间文件夹 id" },
      },
      required: ["pptxBase64"],
    },
    execute(context, args) {
      try {
        return toolImportPptx(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_get_deck",
    label: "读取演示详情",
    description: "读取演示结构与每页 slideId / elementId（含页码/自动放映设置摘要）。",
    risk: "read",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        maxSlides: { type: "number", description: "最多页数" },
      },
      required: ["deckId"],
    },
    execute(context, args) {
      try {
        return toolGetDeck(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_add_slide",
    label: "新增幻灯片",
    description: "新增一页：按 layout 生成版式元素，或 copyFrom 复制已有页，返回 slideId。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        layout: { type: "string", description: "版式 id 或 custom:<slug>" },
        title: { type: "string", description: "标题" },
        subtitle: { type: "string", description: "副标题" },
        bullets: { type: "array", items: { type: "string" }, description: "正文要点" },
        notes: { type: "string", description: "演讲者备注" },
        background: BACKGROUND_SCHEMA,
        image: { type: "string" },
        elements: { type: "array", items: { type: "object" }, description: "追加元素" },
        index: { type: "number", description: "插入位置" },
        copyFrom: { type: "string" },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId"],
    },
    execute(context, args) {
      try {
        return toolAddSlide(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_update_slide",
    label: "修改幻灯片",
    description: "修改某页版式/背景/备注/切换/顺序或隐藏状态，只传要改的字段。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        slideId: SLIDE_ID,
        layout: { type: "string", description: "版式 id 或 custom:<slug>" },
        background: BACKGROUND_SCHEMA,
        notes: { type: "string" },
        transition: { type: "string", enum: TRANSITION_IDS },
        index: { type: "number" },
        hidden: { type: "boolean", description: "true 隐藏该页" },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId", "slideId"],
    },
    execute(context, args) {
      try {
        return toolUpdateSlide(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_update_layout",
    label: "编辑母版布局",
    description: "编辑内置或自定义版式母版：背景、标题/正文样式、强调色、占位符、页脚文本、重命名；reset 重置。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        layoutId: { type: "string", description: "内置版式 id 或 custom:<slug>" },
        background: BACKGROUND_SCHEMA,
        titleStyle: LAYOUT_TITLE_SCHEMA,
        bodyStyle: LAYOUT_BODY_SCHEMA,
        accentColor: { type: "string", description: "强调色 CSS 颜色" },
        placeholders: LAYOUT_PLACEHOLDERS_SCHEMA,
        footerText: { type: "string", description: "页脚文本（支持 {page} 页码变量）" },
        name: { type: "string", description: "重命名自定义版式" },
        reset: { type: "boolean", description: "true 重置该版式样式" },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId", "layoutId"],
    },
    execute(context, args) {
      try {
        return toolUpdateLayout(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_manage_layout",
    label: "管理自定义版式",
    description: "自定义版式管理：list 列表 / create 从内置版式克隆 / delete 删除（页面回退基础版式）。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        action: { type: "string", enum: ["list", "create", "delete"], description: "操作，默认 list" },
        key: { type: "string", description: "自定义版式 key（custom:<slug>）" },
        name: { type: "string", description: "版式名称（≤40 字）" },
        base: { type: "string", enum: LAYOUT_IDS, description: "克隆的基础内置版式" },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId"],
    },
    execute(context, args) {
      try {
        return toolManageLayout(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_delete_slide",
    label: "删除幻灯片",
    description: "删除指定页（至少保留一页），删除后不可撤销。",
    risk: "write",
    parameters: {
      type: "object",
      properties: { deckId: DECK_ID, slideId: SLIDE_ID, expectedRevision: EXPECTED_REVISION },
      required: ["deckId", "slideId"],
    },
    execute(context, args) {
      try {
        return toolDeleteSlide(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_reorder_slides",
    label: "调整幻灯片顺序",
    description: "按 slideId 数组重排全部页面，order 必须包含每一页。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        order: { type: "array", items: { type: "string" }, description: "全部页面 id 的新顺序" },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId", "order"],
    },
    execute(context, args) {
      try {
        return toolReorderSlides(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_add_elements",
    label: "添加画布元素",
    description: "向某页添加元素（文本/形状/图片/表格/图表），省略坐标自动排布。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        slideId: SLIDE_ID,
        elements: { type: "array", items: ELEMENT_SCHEMA },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId", "slideId", "elements"],
    },
    execute(context, args) {
      try {
        return toolAddElements(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_update_element",
    label: "修改元素",
    description: "修改元素位置尺寸/文本/样式/表格/图表/link，或 locked 锁定解锁，只传要改的字段。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        slideId: SLIDE_ID,
        elementId: ELEMENT_ID,
        patch: { type: "object", description: "要改的字段，如 {x,y,text,link,locked}", additionalProperties: true },
        locked: { type: "boolean", description: "锁定/解锁元素（true 锁定）" },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId", "slideId", "elementId"],
    },
    execute(context, args) {
      try {
        return toolUpdateElement(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_set_animation",
    label: "设置元素动画",
    description: "设置或清除元素动画（类型/方向/时长/延迟/顺序/之后或同时），返回动画摘要。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        slideId: SLIDE_ID,
        elementId: ELEMENT_ID,
        animation: {
          description: "动画对象；null 清除",
          oneOf: [ANIMATION_SCHEMA, { type: "null" }],
        },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId", "slideId", "elementId", "animation"],
    },
    execute(context, args) {
      try {
        return toolSetAnimation(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_group_elements",
    label: "组合元素",
    description: "把同一页的多个元素组合成一个整体，返回 groupId；组合可整体移动缩放删除。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        slideId: SLIDE_ID,
        elementIds: { type: "array", items: { type: "string" }, description: "要组合的元素 id" },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId", "slideId", "elementIds"],
    },
    execute(context, args) {
      try {
        return toolGroupElements(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_ungroup_elements",
    label: "取消组合",
    description: "取消指定组合，把组内子元素还原为独立元素。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        slideId: SLIDE_ID,
        groupId: { type: "string", description: "组合元素 id" },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId", "slideId", "groupId"],
    },
    execute(context, args) {
      try {
        return toolUngroupElements(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_delete_element",
    label: "删除元素",
    description: "删除某页的指定元素。",
    risk: "write",
    parameters: {
      type: "object",
      properties: { deckId: DECK_ID, slideId: SLIDE_ID, elementId: ELEMENT_ID, expectedRevision: EXPECTED_REVISION },
      required: ["deckId", "slideId", "elementId"],
    },
    execute(context, args) {
      try {
        return toolDeleteElement(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_set_theme",
    label: "切换主题",
    description: `切换整份演示的主题（全部页同步）。内置：${THEME_NAMES.join("/")}。`,
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        theme: { oneOf: [{ type: "string", enum: THEME_NAMES }, THEME_OBJECT_SCHEMA], description: "主题名或主题对象" },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId", "theme"],
    },
    execute(context, args) {
      try {
        return toolSetTheme(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_set_notes",
    label: "设置演讲者备注",
    description: "设置或清空某页演讲者备注，导出 PPTX 时写入 notes。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        slideId: SLIDE_ID,
        notes: { type: "string", description: "备注文本，空串清空" },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId", "slideId", "notes"],
    },
    execute(context, args) {
      try {
        return toolSetNotes(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_replace_text",
    label: "批量替换文本",
    description: "在正文、表格、图表与备注中查找替换文本，返回替换次数。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        find: { type: "string", description: "查找文本" },
        replace: { type: "string", description: "替换文本，空串为删除" },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId", "find", "replace"],
    },
    execute(context, args) {
      try {
        return toolReplaceText(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_comment",
    label: "幻灯片评论",
    description: "幻灯片/元素评论：列出、发表、回复、解决、删除（可带 ≤4 张图片附件）。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        action: { type: "string", enum: ["list", "create", "reply", "resolve", "delete"], description: "操作" },
        slideId: SLIDE_ID,
        elementId: ELEMENT_ID,
        body: { type: "string", description: "评论正文（≤4000 字）" },
        parentId: { type: "string", description: "回复的根评论 id" },
        commentId: { type: "string", description: "评论 id（解决/删除）" },
        resolved: { type: "boolean", description: "解决状态，默认 true" },
        author: { type: "string", description: "作者名，默认我" },
        attachments: COMMENT_ATTACHMENTS_PARAM,
      },
      required: ["deckId", "action"],
    },
    execute(context, args) {
      try {
        return toolComment(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_export",
    keywords: "导出 pptx",
    label: "导出演示",
    description: "导出 PPTX（可编辑，含动画/切换/分节/隐藏页/页码）或 HTML，返回大小与下载地址。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        format: { type: "string", enum: ["pptx", "html"], description: "格式，默认 pptx" },
        filename:{type:"string",description:"需保存副本时指定 .pptx 文件名，不含路径。"},
        includeAnimations: { type: "boolean", description: "写入动画/切换，默认 true" },
        includeSections: { type: "boolean", description: "写入 PowerPoint 分节，默认 true" },
        includeHidden: { type: "boolean", description: "HTML 包含隐藏页，默认 false" },
        printTheme: { type: "string", enum: [...PRINT_THEMES], description: "HTML 打印主题，默认 color" },
      },
      required: ["deckId"],
    },
    async execute(context, args) {
      try {
        return await toolExport(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_duplicate",
    label: "复制演示",
    description: "把一份演示复制为副本（标题追加「副本」，内容深拷贝）。",
    risk: "write",
    parameters: {
      type: "object",
      properties: { deckId: DECK_ID, expectedRevision: EXPECTED_REVISION },
      required: ["deckId"],
    },
    execute(context, args) {
      try {
        return toolDuplicate(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_duplicate_slide",
    label: "复制幻灯片",
    description: "复制指定一页并插入其后，返回新页 id。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        slideId: { type: "string", description: "要复制的页 id" },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId", "slideId"],
    },
    execute(context, args) {
      try {
        const deckId = requireId(args, "deckId");
        const slideId = requireId(args, "slideId");
        const result = duplicateSlide(dbOf(context), deckId, slideId, expectedOf(args));
        return text(`已复制幻灯片（新页 id=${result.slide.id}，位于第 ${result.index + 1} 页，共 ${result.deck.slides.length} 页）${revisionLine(result.revision)}。`);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_trash",
    label: "移入回收站",
    description: "把演示移入回收站，之后可用 slides_restore 恢复。",
    risk: "write",
    parameters: {
      type: "object",
      properties: { deckId: DECK_ID, expectedRevision: EXPECTED_REVISION },
      required: ["deckId"],
    },
    execute(context, args) {
      try {
        return toolTrash(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_restore",
    label: "从回收站恢复",
    description: "把回收站中的演示恢复到正常列表。",
    risk: "write",
    parameters: {
      type: "object",
      properties: { deckId: DECK_ID, expectedRevision: EXPECTED_REVISION },
      required: ["deckId"],
    },
    execute(context, args) {
      try {
        return toolRestore(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: "slides_delete",
    label: "彻底删除演示",
    description: "永久删除演示，不可恢复；移入回收站请用 slides_trash。",
    risk: "dangerous",
    parameters: {
      type: "object",
      properties: {
        deckId: DECK_ID,
        force: { type: "boolean", description: "true 彻底删除（默认）" },
        expectedRevision: EXPECTED_REVISION,
      },
      required: ["deckId"],
    },
    execute(context, args) {
      try {
        return toolDelete(context, args);
      } catch (error) {
        return fail(error);
      }
    },
  },
];
