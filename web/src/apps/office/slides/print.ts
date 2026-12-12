/**
 * 在线演示——打印 / 讲义视图的纯函数与常量。
 *
 * 编辑器顶栏「打印」按钮通过浏览器打印（Chromium / Electron 的「另存为 PDF」）
 * 输出三种版式（Batch 4）：
 *   - `slides`：每页一张幻灯片（Round 3 行为，保持完全兼容），可选附备注小字；
 *   - `handout`：讲义，每页 1 / 2 / 4 / 6 张幻灯片网格，可选是否在每张下方附备注；
 *   - `notes`：备注页，每页一张幻灯片缩略图 + 备注全文。
 *
 * Batch 16 起打印参数还有**打印主题**（`theme: color | gray | dark`，默认 color）：
 * 主题只影响打印层视觉（灰度高对比 / 深色纸面），由 `slides.css` 的
 * `.slides-print-theme-*` 规则实现；非法主题回退 color，不阻止打印。
 *
 * 这里的尺寸常量与 `slides.css` 的 `@media print` 一一对应，改纸张/边距时
 * 两边一起改；同时被 `tests/office-slides.test.ts` 直接断言，避免打印布局回归。
 */
import { visibleSlides } from "./hidden";
import {
  NOTES_FONT_DEFAULT,
  NOTES_FONT_LABELS,
  NOTES_FONT_SIZES,
  normalizeNotesFontSize,
  type NotesFontSize,
} from "./notes";
import type { DeckSize } from "./types";

/**
 * Batch 11：打印 / 讲义 / 备注页只输出**可见页**（隐藏页跳过），
 * 与放映、HTML 导出的过滤口径一致。返回新数组，不修改入参。
 */
export function printableSlides<T extends { hidden?: boolean }>(slides: readonly T[]): T[] {
  return visibleSlides(slides);
}

/**
 * A4 横向、10mm 页边距，在 96dpi 下的可打印像素区域：
 * (297 - 20)mm ≈ 1047px 宽，(210 - 20)mm ≈ 718px 高。
 */
export const PRINT_PAGE = {
  width: 1_047,
  height: 718,
  marginMm: 10,
  orientation: "landscape",
} as const;

/**
 * 显示备注时为「画布下方的备注区」预留的高度（px）：
 * 2mm 间距（≈8px）+ 备注区（≤90px，含标题与 padding）+ 取整余量。
 * 保证「一张幻灯片 + 备注」仍能放进同一张 A4 横向纸（718px 高）。
 */
export const PRINT_NOTES_RESERVE_PX = 100;

/** 打印时默认显示演讲者备注（讲义视图）。 */
export const PRINT_NOTES_DEFAULT = true;

/** 备注标题与空备注占位文案。 */
export const PRINT_NOTES_LABEL = "演讲者备注";
export const PRINT_EMPTY_NOTES = "（本页无备注）";

// ------------------------------------------------------- 打印模式（Batch 4）

export const PRINT_MODES = ["slides", "handout", "notes"] as const;
export type PrintMode = (typeof PRINT_MODES)[number];

/** 默认仍是「每页一张幻灯片」，旧行为不变。 */
export const PRINT_MODE_DEFAULT: PrintMode = "slides";

export const PRINT_MODE_LABELS: Readonly<Record<PrintMode, string>> = {
  slides: "每页一张幻灯片",
  handout: "讲义（每页多张）",
  notes: "备注页（幻灯片 + 备注）",
};

export const HANDOUT_PER_PAGE_OPTIONS = [1, 2, 4, 6] as const;
export type HandoutPerPage = (typeof HANDOUT_PER_PAGE_OPTIONS)[number];
export const HANDOUT_DEFAULT_PER_PAGE: HandoutPerPage = 2;

// --------------------------------------------- 备注页字号选项（Batch 15）
//
// 打印参数只在浏览器端使用：不写 deck、无服务端持久化；这里提供统一的参数校验
// （`validatePrintOptions`）与字号类名（`printNotesFontClass`），编辑器打印层与
// 打印 CSS 共用同一套枚举（与演讲者控制台的备注字号完全一致）。

/** 备注字号枚举（复用 `notes.ts` 的三档：小 / 中 / 大）。 */
export const PRINT_NOTES_FONT_SIZES = NOTES_FONT_SIZES;
export type PrintNotesFontSize = NotesFontSize;
/** 打印备注默认字号：中。 */
export const PRINT_NOTES_FONT_DEFAULT: PrintNotesFontSize = NOTES_FONT_DEFAULT;
/** 备注字号中文标签（打印工具栏下拉）。 */
export const PRINT_NOTES_FONT_LABELS = NOTES_FONT_LABELS;

/** 宽松规范化打印备注字号：非法 / 缺省回退 `medium`。 */
export function normalizePrintNotesFont(value: unknown): PrintNotesFontSize {
  return normalizeNotesFontSize(value);
}

/** 打印备注字号 CSS 类名：`slides-print-notes-font-small|medium|large`。 */
export function printNotesFontClass(size: unknown): string {
  return `slides-print-notes-font-${normalizePrintNotesFont(size)}`;
}

// ------------------------------------------------------- 打印主题（Batch 16）
//
// 打印主题只影响**打印层**的视觉，不影响 deck 数据、导出 PPTX，也不写库：
// - `color`（默认）：保持原样，与 Batch 15 之前的打印结果完全一致；
// - `gray`：灰度 + 白底，去掉背景色强调（省墨 / 黑白打印机）；
// - `dark`：深色纸面 + 高对比文字，**幻灯片区不做反相/滤镜**，元素颜色保持可读。
// 服务端 `server/apps/slides/print.ts` 的 `validatePrintOptions` 是同一套枚举与回退规则，
// HTML 导出的 `printTheme` 参数（HTTP / Agent 工具）用它校验。

/** 打印主题枚举（彩色 / 灰度 / 深色）。 */
export const PRINT_THEMES = ["color", "gray", "dark"] as const;
export type PrintTheme = (typeof PRINT_THEMES)[number];

/** 默认打印主题：彩色（旧行为不变）。 */
export const PRINT_THEME_DEFAULT: PrintTheme = "color";

/** 打印主题中文标签（工具栏下拉 / 提示 / 打印层预览）。 */
export const PRINT_THEME_LABELS: Readonly<Record<PrintTheme, string>> = {
  color: "彩色",
  gray: "灰度",
  dark: "深色",
};

/** 打印主题说明（下拉 title 与打印按钮 title）。 */
export const PRINT_THEME_HINTS: Readonly<Record<PrintTheme, string>> = {
  color: "彩色打印：保持原样",
  gray: "灰度打印：去色 + 白底，去掉背景色强调（适合黑白打印机）",
  dark: "深色打印：深色纸面 + 高对比文字，幻灯片元素颜色保持可读",
};

/** 宽松规范化打印主题：非法 / 缺省回退 `color`。 */
export function normalizePrintTheme(value: unknown): PrintTheme {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (PRINT_THEMES as readonly string[]).includes(text) ? (text as PrintTheme) : PRINT_THEME_DEFAULT;
}

/** 打印主题 CSS 类名：`slides-print-theme-color|gray|dark`（打印层根节点）。 */
export function printThemeClass(value: unknown): string {
  return `slides-print-theme-${normalizePrintTheme(value)}`;
}

/** 打印参数（可选字段；缺省走已有默认值）。 */
export interface PrintOptionsInput {
  mode?: unknown;
  perPage?: unknown;
  includeNotes?: unknown;
  notesFontSize?: unknown;
  /** Batch 16：打印主题（color / gray / dark，默认 color）。 */
  theme?: unknown;
}

/** 校验 / 规范化后的打印参数。 */
export interface NormalizedPrintOptions {
  mode: PrintMode;
  perPage: HandoutPerPage;
  includeNotes: boolean;
  notesFontSize: PrintNotesFontSize;
  /** Batch 16：打印主题（非法值回退 `color`）。 */
  theme: PrintTheme;
}

export interface PrintOptionsValidation {
  ok: boolean;
  /** 中文错误列表（ok=false 时非空；options 仍给出回退默认值）。 */
  errors: string[];
  options: NormalizedPrintOptions;
}

/**
 * 打印参数校验（纯函数）：
 * - `mode` 必须是 slides / handout / notes；
 * - `perPage` 必须是 1/2/4/6；
 * - `includeNotes` 必须是布尔；
 * - `notesFontSize` 必须是 small/medium/large；
 * - `theme`（Batch 16）必须是 color/gray/dark。
 * 未提供的字段使用默认值；非法字段记录中文错误并回退默认值，方便前端提示。
 */
export function validatePrintOptions(raw: unknown): PrintOptionsValidation {
  const errors: string[] = [];
  const input =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const mode = PRINT_MODES.includes(input.mode as PrintMode) ? (input.mode as PrintMode) : undefined;
  if (input.mode !== undefined && mode === undefined) {
    errors.push(`打印模式无效：${String(input.mode)}（支持 ${PRINT_MODES.map((item) => PRINT_MODE_LABELS[item]).join(" / ")}）`);
  }
  const perPage = HANDOUT_PER_PAGE_OPTIONS.includes(Number(input.perPage) as HandoutPerPage)
    ? (Number(input.perPage) as HandoutPerPage)
    : undefined;
  if (input.perPage !== undefined && perPage === undefined) {
    errors.push(`讲义每页张数无效：${String(input.perPage)}（支持 ${HANDOUT_PER_PAGE_OPTIONS.join(" / ")}）`);
  }
  let includeNotes: boolean | undefined;
  if (typeof input.includeNotes === "boolean") includeNotes = input.includeNotes;
  else if (input.includeNotes !== undefined) {
    errors.push(`includeNotes 需要布尔值（收到 ${String(input.includeNotes)}）`);
  }
  const rawFont = typeof input.notesFontSize === "string" ? input.notesFontSize.trim().toLowerCase() : "";
  if (input.notesFontSize !== undefined && !(NOTES_FONT_SIZES as readonly string[]).includes(rawFont)) {
    errors.push(`备注字号无效：${String(input.notesFontSize)}（支持 ${NOTES_FONT_SIZES.map((item) => PRINT_NOTES_FONT_LABELS[item]).join(" / ")}）`);
  }
  // Batch 16：打印主题非法只提示并回退 color，不阻止打印。
  const rawTheme = typeof input.theme === "string" ? input.theme.trim().toLowerCase() : "";
  if (input.theme !== undefined && !(PRINT_THEMES as readonly string[]).includes(rawTheme)) {
    errors.push(`打印主题无效：${String(input.theme)}（支持 ${PRINT_THEMES.map((item) => PRINT_THEME_LABELS[item]).join(" / ")}）`);
  }
  return {
    ok: errors.length === 0,
    errors,
    options: {
      mode: mode ?? PRINT_MODE_DEFAULT,
      perPage: perPage ?? HANDOUT_DEFAULT_PER_PAGE,
      includeNotes: includeNotes ?? PRINT_NOTES_DEFAULT,
      notesFontSize: normalizePrintNotesFont(input.notesFontSize),
      theme: normalizePrintTheme(input.theme),
    },
  };
}

/** 讲义网格的行列数：2 张 = 2 列；4 张 = 2×2；6 张 = 3 列 × 2 行。 */
export function handoutGrid(perPage: HandoutPerPage): { rows: number; cols: number } {
  switch (perPage) {
    case 1:
      return { rows: 1, cols: 1 };
    case 2:
      return { rows: 1, cols: 2 };
    case 4:
      return { rows: 2, cols: 2 };
    case 6:
    default:
      return { rows: 2, cols: 3 };
  }
}

/** 讲义页内网格间距（px）。 */
export const HANDOUT_GAP_PX = 12;
/** 讲义「含备注」时每个网格单元为备注预留的高度（px，CSS 里按 mm 折算约 12mm）。 */
export const HANDOUT_NOTES_RESERVE_PX = 46;
/** 备注页里幻灯片最大高度占纸张可打印高度的比例（其余留给备注全文）。 */
export const NOTES_PAGE_SLIDE_RATIO = 0.55;
/** 备注页幻灯片与下方备注全文的间距。 */
export const NOTES_PAGE_GAP_PX = 10;

export interface PrintPageMetrics {
  /** 画布 → 纸张的等比缩放。 */
  scale: number;
  /** 缩放后的画布宽高（打印容器用）。 */
  width: number;
  height: number;
  showNotes: boolean;
}

/**
 * 按画布尺寸计算单页打印缩放：等比缩放到纸张可打印区域（宽、高任一先到边界），
 * 显示备注时从可用高度里预留备注区，避免备注把幻灯片挤到第二张纸。
 */
export function printPageMetrics(size: DeckSize, options: { showNotes?: boolean } = {}): PrintPageMetrics {
  const width = Math.max(1, Number(size.width) || 1);
  const height = Math.max(1, Number(size.height) || 1);
  const showNotes = options.showNotes ?? PRINT_NOTES_DEFAULT;
  const availableHeight = Math.max(80, PRINT_PAGE.height - (showNotes ? PRINT_NOTES_RESERVE_PX : 0));
  const scale = Math.max(0.1, Math.min(PRINT_PAGE.width / width, availableHeight / height));
  const rounded = Math.round(scale * 1000) / 1000;
  return {
    scale: rounded,
    width: Math.round(width * rounded),
    height: Math.round(height * rounded),
    showNotes,
  };
}

/** 调用浏览器打印；在 Node / 测试环境安全返回 false（不抛错）。 */
export function printDocument(): boolean {
  if (typeof window === "undefined" || typeof window.print !== "function") return false;
  window.print();
  return true;
}

// ------------------------------------------------- 讲义 / 备注页布局（Batch 4）

export interface PrintRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 打印计划里的一个幻灯片单元（含缩放到纸张上的画布尺寸与可选备注区）。 */
export interface PrintPlanCell extends PrintRect {
  slideIndex: number;
  scale: number;
  /** 讲义「含备注」/ 备注页时的备注区（相对同一张纸的坐标）。 */
  notes?: PrintRect;
}

/** 一页打印内容：slides 模式 1 个 cell；handout 模式 1–6 个；notes 模式 1 个 + 备注区。 */
export interface PrintPlanPage {
  pageNumber: number;
  mode: PrintMode;
  cells: PrintPlanCell[];
  showNotes: boolean;
  /** Batch 15：备注字号（打印层 class 与提示共用；默认 medium）。 */
  notesFontSize: PrintNotesFontSize;
  /** Batch 16：打印主题（打印层根节点 / 每页 data-print-theme 共用；默认 color）。 */
  theme: PrintTheme;
  handout?: { perPage: HandoutPerPage; rows: number; cols: number };
  /** 备注页整页备注区（与 cell.notes 相同，便于渲染层直接使用）。 */
  notes?: PrintRect;
}

/** 讲义单页尺寸计算：网格单元内等比缩放画布并按需在下方留备注区。 */
export function handoutPageMetrics(
  size: DeckSize,
  perPage: HandoutPerPage,
  options: { includeNotes?: boolean } = {},
): {
  grid: { rows: number; cols: number };
  cell: { width: number; height: number };
  scale: number;
  drawWidth: number;
  drawHeight: number;
  notesReserve: number;
} {
  const width = Math.max(1, Number(size.width) || 1);
  const height = Math.max(1, Number(size.height) || 1);
  const grid = handoutGrid(perPage);
  const notesReserve = options.includeNotes ? HANDOUT_NOTES_RESERVE_PX : 0;
  const cellWidth = Math.max(1, (PRINT_PAGE.width - HANDOUT_GAP_PX * (grid.cols - 1)) / grid.cols);
  const cellHeight = Math.max(1, (PRINT_PAGE.height - HANDOUT_GAP_PX * (grid.rows - 1)) / grid.rows);
  const availableHeight = Math.max(40, cellHeight - notesReserve);
  const scale = Math.max(0.05, Math.min(cellWidth / width, availableHeight / height));
  const rounded = Math.round(scale * 1000) / 1000;
  return {
    grid,
    cell: { width: cellWidth, height: cellHeight },
    scale: rounded,
    drawWidth: Math.round(width * rounded),
    drawHeight: Math.round(height * rounded),
    notesReserve,
  };
}

export interface HandoutPageLayout {
  pageNumber: number;
  perPage: HandoutPerPage;
  grid: { rows: number; cols: number };
  cells: PrintPlanCell[];
}

/** 把幻灯片按讲义每页张数分页并计算每张的纸张坐标（左上角居中于网格单元）。 */
export function planHandoutPages(
  slideCount: number,
  size: DeckSize,
  perPage: HandoutPerPage = HANDOUT_DEFAULT_PER_PAGE,
  options: { includeNotes?: boolean } = {},
): HandoutPageLayout[] {
  const total = Math.max(0, Math.trunc(slideCount));
  const metrics = handoutPageMetrics(size, perPage, options);
  const pages: HandoutPageLayout[] = [];
  for (let start = 0; start < total; start += perPage) {
    const cells: PrintPlanCell[] = [];
    for (let indexOnPage = 0; indexOnPage < perPage && start + indexOnPage < total; indexOnPage += 1) {
      const row = Math.floor(indexOnPage / metrics.grid.cols);
      const column = indexOnPage % metrics.grid.cols;
      const cellX = column * (metrics.cell.width + HANDOUT_GAP_PX);
      const cellY = row * (metrics.cell.height + HANDOUT_GAP_PX);
      const x = Math.round(cellX + (metrics.cell.width - metrics.drawWidth) / 2);
      const y = Math.round(cellY + (metrics.cell.height - metrics.notesReserve - metrics.drawHeight) / 2);
      const cell: PrintPlanCell = {
        slideIndex: start + indexOnPage,
        x,
        y,
        width: metrics.drawWidth,
        height: metrics.drawHeight,
        scale: metrics.scale,
      };
      if (options.includeNotes) {
        cell.notes = {
          x: Math.round(cellX),
          y: Math.round(cellY + metrics.drawHeight + 4),
          width: Math.round(metrics.cell.width),
          height: Math.max(0, Math.round(metrics.notesReserve - 4)),
        };
      }
      cells.push(cell);
    }
    pages.push({
      pageNumber: pages.length + 1,
      perPage,
      grid: metrics.grid,
      cells,
    });
  }
  return pages;
}

export interface NotesPageMetrics {
  scale: number;
  width: number;
  height: number;
  canvas: PrintRect;
  notes: PrintRect;
}

/** 备注页：幻灯片缩略图在上（不超过 55% 纸高），备注全文在下占据剩余空间。 */
export function notesPageMetrics(size: DeckSize): NotesPageMetrics {
  const width = Math.max(1, Number(size.width) || 1);
  const height = Math.max(1, Number(size.height) || 1);
  const maxSlideHeight = Math.max(80, PRINT_PAGE.height * NOTES_PAGE_SLIDE_RATIO);
  const scale = Math.max(0.1, Math.min(PRINT_PAGE.width / width, maxSlideHeight / height));
  const rounded = Math.round(scale * 1000) / 1000;
  const drawWidth = Math.round(width * rounded);
  const drawHeight = Math.round(height * rounded);
  const canvas: PrintRect = {
    x: Math.round((PRINT_PAGE.width - drawWidth) / 2),
    y: 0,
    width: drawWidth,
    height: drawHeight,
  };
  const notesY = drawHeight + NOTES_PAGE_GAP_PX;
  const notes: PrintRect = {
    x: 0,
    y: notesY,
    width: PRINT_PAGE.width,
    height: Math.max(0, PRINT_PAGE.height - notesY),
  };
  return { scale: rounded, width: drawWidth, height: drawHeight, canvas, notes };
}

export interface PrintPlanOptions {
  mode?: PrintMode;
  perPage?: HandoutPerPage;
  /** slides / handout 模式是否附备注；notes 模式固定显示备注全文。 */
  includeNotes?: boolean;
  /** Batch 15：备注字号（小/中/大，默认 medium；不影响幻灯片缩放）。 */
  notesFontSize?: PrintNotesFontSize;
  /** Batch 16：打印主题（彩色/灰度/深色，默认 color；只影响打印层视觉）。 */
  theme?: PrintTheme;
}

/**
 * 统一打印计划（编辑器打印层唯一的布局数据源）：
 * - slides：每页 1 张，缩放规则与 Round 3 的 printPageMetrics 完全一致；
 * - handout：按 1/2/4/6 张网格分页，可选在每张下方附备注小字；
 * - notes：每页 1 张 + 备注全文。
 * 每页都携带规范化后的备注字号与打印主题（非法值回退 medium / color）。
 */
export function printPlan(slideCount: number, size: DeckSize, options: PrintPlanOptions = {}): PrintPlanPage[] {
  const mode = options.mode ?? PRINT_MODE_DEFAULT;
  const total = Math.max(0, Math.trunc(slideCount));
  const notesFontSize = normalizePrintNotesFont(options.notesFontSize);
  const theme = normalizePrintTheme(options.theme);
  if (mode === "handout") {
    const perPage = options.perPage ?? HANDOUT_DEFAULT_PER_PAGE;
    const includeNotes = options.includeNotes ?? false;
    return planHandoutPages(total, size, perPage, { includeNotes }).map((page) => ({
      pageNumber: page.pageNumber,
      mode,
      cells: page.cells,
      showNotes: includeNotes,
      notesFontSize,
      theme,
      handout: { perPage, rows: page.grid.rows, cols: page.grid.cols },
    }));
  }
  if (mode === "notes") {
    const metrics = notesPageMetrics(size);
    const pages: PrintPlanPage[] = [];
    for (let index = 0; index < total; index += 1) {
      pages.push({
        pageNumber: index + 1,
        mode,
        cells: [
          {
            slideIndex: index,
            x: metrics.canvas.x,
            y: metrics.canvas.y,
            width: metrics.width,
            height: metrics.height,
            scale: metrics.scale,
            notes: metrics.notes,
          },
        ],
        showNotes: true,
        notesFontSize,
        theme,
        notes: metrics.notes,
      });
    }
    return pages;
  }
  const showNotes = options.includeNotes ?? PRINT_NOTES_DEFAULT;
  const metrics = printPageMetrics(size, { showNotes });
  const pages: PrintPlanPage[] = [];
  for (let index = 0; index < total; index += 1) {
    pages.push({
      pageNumber: index + 1,
      mode: "slides",
      cells: [{ slideIndex: index, x: 0, y: 0, width: metrics.width, height: metrics.height, scale: metrics.scale }],
      showNotes,
      notesFontSize,
      theme,
    });
  }
  return pages;
}

/** 打印主题说明文案（工具栏下拉 title / 打印按钮 title）。 */
export function printThemeHint(theme: PrintTheme = PRINT_THEME_DEFAULT): string {
  return PRINT_THEME_HINTS[normalizePrintTheme(theme)];
}

/** 讲义 / 备注页的说明文案（打印按钮 title 与提示）。 */
export function printModeHint(
  mode: PrintMode,
  perPage: HandoutPerPage = HANDOUT_DEFAULT_PER_PAGE,
  includeNotes = PRINT_NOTES_DEFAULT,
  notesFont: PrintNotesFontSize = PRINT_NOTES_FONT_DEFAULT,
  theme: PrintTheme = PRINT_THEME_DEFAULT,
): string {
  const themeSuffix = theme === PRINT_THEME_DEFAULT ? "" : `，主题：${PRINT_THEME_LABELS[normalizePrintTheme(theme)]}`;
  if (mode === "handout") return `讲义：每页 ${perPage} 张${includeNotes ? "，含备注" : ""}${themeSuffix}`;
  if (mode === "notes")
    return `备注页：每页一张幻灯片 + 备注全文（字号：${PRINT_NOTES_FONT_LABELS[normalizePrintNotesFont(notesFont)]}）${themeSuffix}`;
  return `每页一张幻灯片${includeNotes ? "，含备注" : ""}${themeSuffix}`;
}
