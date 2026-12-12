/**
 * 演讲者备注视图——纯函数层（Batch 15，无 React / DOM 依赖，Node 测试可直接 import）。
 *
 * 增强点（仅前端视图 / 打印选项，不改变 deck 数据、不新增服务端持久化字段）：
 * - **备注字号**：小 / 中 / 大三档（演讲者控制台 + 打印备注页共用同一套枚举与类名）；
 * - **备注滚动同步当前页**：换页时备注区回到顶部，同页内保留用户的滚动位置；
 * - **备注可折叠**：折叠状态切换的纯函数（面板渲染用）；
 * - **计时格式化**：复用 `presenter.formatTimer`，这里提供控制台按钮状态与提示文案。
 *
 * 打印参数校验（`print.ts` 的 `validatePrintOptions`）复用这里的字号枚举，
 * 服务端导出无需持久化这些参数。
 */

/** 备注字号档位（顺序固定：小 → 中 → 大）。 */
export const NOTES_FONT_SIZES = ["small", "medium", "large"] as const;
export type NotesFontSize = (typeof NOTES_FONT_SIZES)[number];

/** 默认备注字号（中）。 */
export const NOTES_FONT_DEFAULT: NotesFontSize = "medium";

/** 三档字号的中文标签（下拉框 / 打印提示共用）。 */
export const NOTES_FONT_LABELS: Readonly<Record<NotesFontSize, string>> = {
  small: "小",
  medium: "中",
  large: "大",
};

/** 相对默认字号（中 = 1）的缩放系数；CSS 变量 / 内联样式兜底用。 */
export const NOTES_FONT_SCALE: Readonly<Record<NotesFontSize, number>> = {
  small: 0.85,
  medium: 1,
  large: 1.3,
};

/** 三档字号对应的基准像素（演讲者控制台备注区）。 */
export const NOTES_FONT_BASE_PX: Readonly<Record<NotesFontSize, number>> = {
  small: 13,
  medium: 15,
  large: 18,
};

/** 下拉选项（稳定顺序，testid 由调用方按 id 生成）。 */
export const NOTES_FONT_OPTIONS: ReadonlyArray<{ id: NotesFontSize; label: string }> = NOTES_FONT_SIZES.map((id) => ({
  id,
  label: NOTES_FONT_LABELS[id],
}));

/** 宽松规范化备注字号：非法 / 缺省一律回退 medium（旧调用 / 坏参数不报错）。 */
export function normalizeNotesFontSize(value: unknown): NotesFontSize {
  if (typeof value !== "string") return NOTES_FONT_DEFAULT;
  const text = value.trim().toLowerCase();
  return (NOTES_FONT_SIZES as readonly string[]).includes(text) ? (text as NotesFontSize) : NOTES_FONT_DEFAULT;
}

/** 备注字号的 CSS 类名：`slides-notes-font-small|medium|large`（非法回退 medium）。 */
export function notesFontClass(size: unknown): string {
  return `slides-notes-font-${normalizeNotesFontSize(size)}`;
}

/** 备注字号的中文标签（非法值显示「中」）。 */
export function notesFontLabel(size: unknown): string {
  return NOTES_FONT_LABELS[normalizeNotesFontSize(size)];
}

/** 备注字号基准像素（非法值回退 medium 的 15px）。 */
export function notesFontPx(size: unknown): number {
  return NOTES_FONT_BASE_PX[normalizeNotesFontSize(size)];
}

/**
 * 换页时备注滚动位置：页码变了 → 回到顶部（0）；同一页 → 保留当前滚动位置。
 * `currentScrollTop` 为 NaN / 负数时归零。
 */
export function notesScrollTopOnSlideChange(
  previousSlideId: string | null | undefined,
  nextSlideId: string | null | undefined,
  currentScrollTop: number,
): number {
  const current = Number.isFinite(currentScrollTop) ? Math.max(0, currentScrollTop) : 0;
  if (!previousSlideId || previousSlideId !== nextSlideId) return 0;
  return current;
}

/** 备注滚动同步结果（true = 本次换页重置了滚动位置）。 */
export interface NotesScrollSync {
  changed: boolean;
  scrollTop: number;
}

/** 备注滚动同步的纯函数包装（React effect 里直接 set 返回值）。 */
export function notesScrollSync(
  previousSlideId: string | null | undefined,
  nextSlideId: string | null | undefined,
  currentScrollTop: number,
): NotesScrollSync {
  const scrollTop = notesScrollTopOnSlideChange(previousSlideId, nextSlideId, currentScrollTop);
  return { changed: scrollTop !== currentScrollTop, scrollTop };
}

/** 备注面板折叠状态切换。 */
export function toggleNotesCollapsed(collapsed: boolean): boolean {
  return !collapsed;
}

/** 备注面板状态摘要（`备注 · 中号 · 已折叠`），供控制台 header / 测试断言。 */
export function notesPanelSummary(options: { collapsed?: boolean; font?: unknown; hasNotes?: boolean } = {}): string {
  const font = notesFontLabel(options.font);
  const state = options.collapsed ? "已折叠" : "展开";
  const notes = options.hasNotes === false ? "本页无备注" : "当前页备注";
  return `${notes} · ${font}号 · ${state}`;
}
