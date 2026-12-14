/**
 * 在线演示编辑器。
 *
 * 结构：顶部工具栏（返回/标题/保存状态/画布尺寸/主题/版式/导出/放映）+ 左侧缩略图 +
 * 中间按 deck.size 等比的画布（拖拽、缩放、旋转、多选、对齐吸附、原位文本编辑、
 * 组合整体操作）+ 右侧属性面板；底部无额外状态栏。
 *
 * 保存策略：文本/几何/样式等高频修改先在本地即时生效，800ms debounce 后把
 * 整份 deck PATCH 回服务端；新增页/复制页/新增元素这类需要版式引擎生成初始
 * 元素的操作直接调用服务端并采用返回的 deck。撤销栈保存整份 deck 快照，
 * 撤销后用同样的整稿保存恢复。
 *
 * 乐观并发（Round 5）：编辑器在加载/保存后记录 `revision`，每次自动保存与
 * 结构性写请求都带上 `expectedRevision`。若服务端返回 409（另一个窗口或
 * Agent 已更新），自动重新拉取最新 deck、清空过期撤销栈、把状态显示为
 * 「已刷新」并 toast「内容已在别处更新，已加载最新版本」——绝不用旧快照覆盖。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent, MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import {
  addElements,
  addSlide,
  addSlideComment,
  createDeckLayout,
  defaultElementFor,
  deleteDeckLayout,
  deleteSlide,
  deleteSlideComment,
  downloadDeck,
  duplicateSlide,
  fetchSlideComments,
  fetchThemes,
  getDeck,
  groupElements,
  patchDeck,
  reorderSlides as reorderSlidesApi,
  runSlideAi,
  ungroupElements,
  updateDeckLayout,
  updateSlideComment,
} from "./api";
import { AI_PAGE_COUNT_DEFAULT, aiResultFromResponse, buildSlideAiRequest, outlineSummaryText, outlineToSlideInputs, type SlidesAiResultState } from "./ai";
import { SlidesAiPanel } from "./ai-panel";
import { SlideCanvas } from "./canvas";
import type { CanvasQuickAction } from "./canvas";
import {
  commentBadgeText,
  elementCommentMarkers,
  unresolvedCountBySlide,
  unresolvedRootCount,
  visibleCommentThreads,
  type SlideCommentAttachment,
  type SlideCommentThread,
} from "./comments";
import { CommentsPanel } from "./comments-panel";
import { dragSlideTo, reorderTimelineRows } from "./drag-reorder";
import { reorderSections, sameSectionOrder } from "./drag-reorder";
import { SlideSurface, elementPlainText, transformGroupChildren } from "./element-view";
import {
  hiddenEyeIcon,
  hiddenSlideCount,
  presentationStartIndex,
  toggleSlidesHidden,
  visibleSlides,
} from "./hidden";
import { Inspector, readSlideImageFileAsDataUrl } from "./inspector";
import type { AlignMode, DistributeAxis, LayerAction } from "./inspector";
import { LayoutEditor } from "./layout-panel";
import {
  applyLayoutToSlides,
  hasLayoutStyle,
  layoutStyleSummary,
  mergeLayoutStyle,
  type LayoutApplyScope,
} from "./layout-editor";
import {
  applyCustomLayoutStylePatch,
  customLayoutCreateError,
  isCustomLayoutId,
  layoutLabel,
  layoutOptions as buildLayoutOptions,
  resolveLayoutStyle,
  type LayoutOption,
} from "./custom-layouts";
import {
  canEditElement,
  lockActionNotice,
  lockedSkipNotice,
  nextLockValue,
} from "./locking";
import { Presenter, openAudienceWindow } from "./presenter-view";
import { applyDeckSettings, pageNumberAt, showSlideNumbers, type DeckSettingsPatch } from "./numbering";
import {
  applyPlaceholderInheritance,
  detachPlaceholder,
  isExplicitStylePatch,
  switchLayoutPlaceholders,
} from "./placeholder";
import { RecordingControls, useScreenRecorder } from "./recording-controls";
import {
  HANDOUT_DEFAULT_PER_PAGE,
  HANDOUT_PER_PAGE_OPTIONS,
  PRINT_EMPTY_NOTES,
  PRINT_MODE_DEFAULT,
  PRINT_MODE_LABELS,
  PRINT_MODES,
  PRINT_NOTES_DEFAULT,
  PRINT_NOTES_FONT_DEFAULT,
  PRINT_NOTES_FONT_LABELS,
  PRINT_NOTES_FONT_SIZES,
  PRINT_NOTES_LABEL,
  PRINT_THEMES,
  PRINT_THEME_DEFAULT,
  PRINT_THEME_HINTS,
  PRINT_THEME_LABELS,
  printDocument,
  printModeHint,
  printNotesFontClass,
  printPageMetrics,
  printPlan,
  printThemeClass,
  printableSlides,
  validatePrintOptions,
  type HandoutPerPage,
  type PrintMode,
  type PrintTheme,
} from "./print";
import type { NotesFontSize } from "./notes";
import { isShortcutsOverlayKey } from "./shortcuts";
import { ShortcutOverlay } from "./shortcut-overlay";
import { CONFLICT_NOTICE, SAVE_STATE_LABEL, isRevisionConflict, normalizeRevision, revisionFromResponse } from "./revision";
import {
  assignSlideToSection,
  createSection,
  deleteSection,
  moveSlideInSection,
  renameSection,
  sectionGroups,
  sectionSummary,
  type SectionGroup,
} from "./sections";
import { ShapePicker } from "./shape-picker";
import { TableEditorPanel } from "./table-panel";
import { TimelinePanel } from "./timeline-panel";
import {
  applyAnimationToElements,
  applyTimelineOrder,
  clearAnimations,
  patchTimelineAnimation,
  reorderAnimation,
  timelineRows,
  type TimelineDirection,
} from "./timeline";
import type { OfficeEditorProps } from "../surface";
import {
  CANVAS_SIZE_LIMITS,
  type AnimationStartMode,
  type AnimationType,
  type DeckContent,
  type DeckItemSummary,
  type DeckSize,
  type DeckTheme,
  type ElementPatch,
  type LayoutMeta,
  type SaveState,
  type SizePreset,
  type Slide,
  type SlideElement,
  type SlideLayoutId,
  type SlidesAiAction,
  type TextParagraph,
  type ThemeCatalog,
} from "./types";

const SAVE_DEBOUNCE_MS = 800;
/** 冲突重载后留给用户看「已刷新」的时间（之后第一次编辑会自然回到未保存/已保存）。 */
const REFRESHED_STATE_MS = 4_000;
const THUMB_WIDTH = 150;
/** 演讲者备注上限（与服务端 model.ts 的 MAX_NOTES 一致）。 */
const AI_NOTES_MAX = 4_000;

const FALLBACK_LAYOUTS: LayoutMeta[] = [
  { id: "title", label: "封面" },
  { id: "title_content", label: "标题和内容" },
  { id: "section", label: "章节页" },
  { id: "two_column", label: "双栏" },
  { id: "blank", label: "空白" },
  { id: "quote", label: "引用" },
  { id: "image_title", label: "图文页" },
  { id: "comparison", label: "对比页" },
];

const FALLBACK_SIZES: SizePreset[] = [
  { id: "16:9", label: "16:9 宽屏", width: 960, height: 540 },
  { id: "4:3", label: "4:3 标准", width: 960, height: 720 },
  { id: "16:10", label: "16:10", width: 960, height: 600 },
];

function cloneDeck(deck: DeckContent): DeckContent {
  return JSON.parse(JSON.stringify(deck)) as DeckContent;
}

function round(value: number): number {
  return Math.round(value);
}

function makeLocalId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function elementOfSlide(slide: Slide, id: string): SlideElement | undefined {
  return slide.elements.find((element) => element.id === id);
}

/** 深拷贝元素树并递归分配新的前端临时 id（复制组合 / 粘贴时用）。 */
function cloneElementTree(element: SlideElement, used: Set<string>): SlideElement {
  const copy = JSON.parse(JSON.stringify(element)) as SlideElement;
  let id = makeLocalId("el");
  while (used.has(id)) id = makeLocalId("el");
  used.add(id);
  copy.id = id;
  if (copy.type === "group") copy.children = copy.children.map((child) => cloneElementTree(child, used));
  return copy;
}

/** 切换画布比例时按新尺寸等比缩放整份 deck（元素几何 + 字号）。 */
function scaleDeckToSize(deck: DeckContent, next: DeckSize): DeckContent {
  const sx = next.width / Math.max(1, deck.size.width);
  const sy = next.height / Math.max(1, deck.size.height);
  const scale = Math.min(sx, sy);
  const mapElement = (element: SlideElement): SlideElement => {
    const copy = JSON.parse(JSON.stringify(element)) as SlideElement;
    copy.x = round(copy.x * sx);
    copy.y = round(copy.y * sy);
    copy.w = Math.max(16, round(copy.w * sx));
    copy.h = Math.max(16, round(copy.h * sy));
    if (copy.type === "text") {
      for (const paragraph of copy.paragraphs) {
        for (const run of paragraph.runs) {
          if (run.size !== undefined) run.size = Math.max(6, Math.min(200, round(run.size * scale)));
        }
      }
      if (copy.style?.padding !== undefined) copy.style.padding = round(copy.style.padding * scale);
    } else if (copy.type === "shape") {
      copy.strokeWidth = round(copy.strokeWidth * scale);
      copy.radius = round(copy.radius * scale);
      if (copy.fontSize !== undefined) copy.fontSize = Math.max(8, Math.min(120, round(copy.fontSize * scale)));
    } else if (copy.type === "table" && copy.style?.fontSize !== undefined) {
      copy.style.fontSize = Math.max(6, Math.min(72, round(copy.style.fontSize * scale)));
    } else if (copy.type === "group") {
      copy.children = copy.children.map(mapElement);
    }
    return copy;
  };
  return {
    ...deck,
    size: next,
    slides: deck.slides.map((slide) => ({ ...slide, elements: slide.elements.map(mapElement) })),
  };
}

function sizeIdOf(size: DeckSize, options: SizePreset[]): string {
  return options.find((option) => option.width === size.width && option.height === size.height)?.id ?? "custom";
}

/** 移动一个顶层元素到 (x,y)：组合会同步平移子元素。 */
function moveElement(element: SlideElement, nextX: number, nextY: number): void {
  if (element.type === "group") {
    const origin = { x: element.x, y: element.y, w: element.w, h: element.h };
    element.children = transformGroupChildren(element.children, origin, {
      x: nextX,
      y: nextY,
      w: element.w,
      h: element.h,
    });
  }
  element.x = nextX;
  element.y = nextY;
}

function normalizeZ(slide: Slide): void {
  const ordered = [...slide.elements].sort((a, b) => a.z - b.z);
  ordered.forEach((element, index) => {
    element.z = index;
  });
}

interface ThumbnailRailProps {
  deck: DeckContent;
  activeSlideId: string;
  onSelect: (slideId: string) => void;
  onAdd: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onMove: (direction: -1 | 1) => void;
  /** Batch 4：在节内上移 / 下移（无分节时等价于整稿移动）。 */
  onMoveInSection: (slideId: string, direction: -1 | 1) => void;
  /** Batch 9：拖拽重排 / 跨节移动（targetIndex 为移除被拖页后的节内插入下标）。 */
  onReorderSlide: (draggedSlideId: string, targetSectionId: string | null, targetIndex: number) => void;
  /** Batch 4：新建节（把当前页移入新节）。 */
  onAddSection: () => void;
  onRenameSection: (sectionId: string, name: string) => void;
  onDeleteSection: (sectionId: string) => void;
  onAssignSection: (slideId: string, sectionId: string | null) => void;
  /** Batch 6：每页未解决的评论数（缩略图右上角角标）。 */
  commentBadges: Record<string, number>;
  /** Batch 11：单页 / 批量切换隐藏页（hidden=true 隐藏，false 显示）。 */
  onSetHidden: (slideIds: string[], hidden: boolean) => void;
  /** Batch 11：「显示全部隐藏页」。 */
  onShowAllHidden: () => void;
  /** Batch 11：拖拽分节重排（sections 数组顺序）。 */
  onReorderSection: (fromSectionId: string, toSectionId: string) => void;
  /** v1.0.5：缩略图右键上下文菜单。 */
  onThumbContextMenu?: (payload: { clientX: number; clientY: number; slideId: string }) => void;
}

function ThumbnailRail({
  deck,
  activeSlideId,
  onSelect,
  onAdd,
  onDuplicate,
  onDelete,
  onMove,
  onMoveInSection,
  onReorderSlide,
  onAddSection,
  onRenameSection,
  onDeleteSection,
  onAssignSection,
  commentBadges,
  onSetHidden,
  onShowAllHidden,
  onReorderSection,
  onThumbContextMenu,
}: ThumbnailRailProps) {
  const activeIndex = Math.max(0, deck.slides.findIndex((slide) => slide.id === activeSlideId));
  const thumbHeight = Math.round((THUMB_WIDTH * deck.size.height) / deck.size.width);
  const thumbScale = THUMB_WIDTH / deck.size.width;
  const groups = sectionGroups(deck);
  const hasSections = Boolean(deck.sections?.length);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  /** Batch 9：拖拽中的页 id 与缩略图落点（before/after 视觉指示线）。 */
  const [draggingSlideId, setDraggingSlideId] = useState<string | null>(null);
  const [thumbDrop, setThumbDrop] = useState<{ slideId: string; position: "before" | "after" } | null>(null);
  /**
   * Batch 11：多选缩略图（Ctrl/Cmd+点击切换、Shift+点击范围选择），用于批量隐藏 / 显示。
   * 空数组 = 没有多选；普通点击会清空多选。
   */
  const [multiSelected, setMultiSelected] = useState<string[]>([]);
  /** Batch 11：分节拖拽状态（拖动手柄 / 目标节高亮）。 */
  const [draggingSectionId, setDraggingSectionId] = useState<string | null>(null);
  const [sectionDropTarget, setSectionDropTarget] = useState<string | null>(null);
  const hiddenCount = hiddenSlideCount(deck.slides);
  const selectedSlideIds = multiSelected.filter((slideId) => deck.slides.some((slide) => slide.id === slideId));
  const clearDragState = (): void => {
    setDraggingSlideId(null);
    setThumbDrop(null);
    setDropTarget(null);
    setDraggingSectionId(null);
    setSectionDropTarget(null);
  };
  const toggleCollapsed = (sectionId: string): void => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      return next;
    });
  };
  /** 缩略图点击：Shift 范围选择 / Ctrl·Cmd 单项多选 / 普通点击单选。 */
  const handleThumbClick = (slide: Slide, index: number, event: ReactMouseEvent): void => {
    const native = event.nativeEvent as MouseEvent;
    if (native.shiftKey && activeIndex >= 0) {
      const start = Math.min(activeIndex, index);
      const end = Math.max(activeIndex, index);
      setMultiSelected(deck.slides.slice(start, end + 1).map((entry) => entry.id));
      return;
    }
    if (native.ctrlKey || native.metaKey) {
      setMultiSelected((previous) =>
        previous.includes(slide.id) ? previous.filter((id) => id !== slide.id) : [...previous, slide.id],
      );
      return;
    }
    setMultiSelected([]);
    onSelect(slide.id);
  };
  const activeGroup = hasSections ? groups.find((group) => group.slides.some((item) => item.slide.id === activeSlideId)) : undefined;
  const activeGroupPosition = activeGroup ? activeGroup.slides.findIndex((item) => item.slide.id === activeSlideId) : -1;
  const canMoveUp = hasSections ? activeGroupPosition > 0 : activeIndex > 0;
  const canMoveDown = hasSections
    ? activeGroupPosition >= 0 && activeGroupPosition < (activeGroup?.slides.length ?? 0) - 1
    : activeIndex < deck.slides.length - 1;

  const renderThumb = (slide: Slide, index: number, group?: SectionGroup) => {
    const active = slide.id === activeSlideId;
    const hidden = slide.hidden === true;
    const multi = multiSelected.includes(slide.id);
    const sectionId = group?.section?.id ?? null;
    const groupIds = (group ? group.slides.map((item) => item.slide.id) : deck.slides.map((item) => item.id)).filter(
      (id) => id !== draggingSlideId,
    );
    const dropPosition = thumbDrop?.slideId === slide.id ? thumbDrop.position : undefined;
    const dropPositionAt = (event: DragEvent<HTMLButtonElement>): "before" | "after" => {
      const rect = event.currentTarget.getBoundingClientRect();
      return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
    };
    return (
      <div
        key={slide.id}
        className={`slide-thumb-wrap ${hidden ? "hidden" : ""} ${multi ? "multi-selected" : ""}`}
        data-hidden={hidden ? "1" : undefined}
      >
        <button
          type="button"
          className={`slide-thumb ${active ? "active" : ""} ${draggingSlideId === slide.id ? "dragging" : ""} ${
            dropPosition ? `drop-${dropPosition}` : ""
          } ${multi ? "multi-selected" : ""}`}
          data-testid="slide-thumb"
          data-slide-id={slide.id}
          data-dragging={draggingSlideId === slide.id ? "1" : undefined}
          data-drop-position={dropPosition}
          data-hidden={hidden ? "1" : undefined}
          title={`第 ${index + 1} 页（${slide.layout}）${hidden ? " · 已隐藏（放映/打印/HTML 导出跳过）" : ""} · 拖动排序；拖到其它分节可移入；Ctrl/Shift+点击多选`}
          aria-label={`第 ${index + 1} 页${hidden ? "（已隐藏）" : ""}`}
          draggable
          onDragStart={(event) => {
            setDraggingSlideId(slide.id);
            setDropTarget(null);
            try {
              event.dataTransfer.setData("text/plain", slide.id);
              event.dataTransfer.effectAllowed = "move";
            } catch {
              // 某些环境禁止写 dataTransfer，本地状态仍然生效。
            }
          }}
          onDragEnd={clearDragState}
          onDragOver={(event) => {
            if (!draggingSlideId || draggingSlideId === slide.id) return;
            event.preventDefault();
            event.stopPropagation();
            try {
              event.dataTransfer.dropEffect = "move";
            } catch {
              // ignore
            }
            setDropTarget(null);
            setThumbDrop({ slideId: slide.id, position: dropPositionAt(event) });
          }}
          onDragLeave={() => setThumbDrop((current) => (current?.slideId === slide.id ? null : current))}
          onDrop={(event) => {
            event.preventDefault();
            event.stopPropagation();
            const draggedId = draggingSlideId;
            const position = dropPositionAt(event);
            clearDragState();
            if (!draggedId || draggedId === slide.id) return;
            const anchor = groupIds.indexOf(slide.id);
            if (anchor < 0) return;
            onReorderSlide(draggedId, sectionId, position === "before" ? anchor : anchor + 1);
          }}
          onClick={(event) => handleThumbClick(slide, index, event)}
          onContextMenu={(event) => {
            if (!onThumbContextMenu) return;
            event.preventDefault();
            event.stopPropagation();
            onSelect(slide.id);
            onThumbContextMenu({ clientX: event.clientX, clientY: event.clientY, slideId: slide.id });
          }}
        >
          <span className="slide-thumb-index">{index + 1}</span>
          <span className="slide-thumb-frame" style={{ width: THUMB_WIDTH, height: thumbHeight }}>
            <span
              className="slide-thumb-scale"
              style={{
                width: deck.size.width,
                height: deck.size.height,
                transform: `scale(${thumbScale})`,
                transformOrigin: "top left",
              }}
            >
              <SlideSurface slide={slide} theme={deck.theme} width={deck.size.width} height={deck.size.height} />
            </span>
          </span>
          {/* Batch 11：隐藏页斜纹遮罩 + 眼睛图标角标。 */}
          {hidden ? (
            <span
              className="slide-thumb-hidden"
              data-testid="slide-hidden-badge"
              data-slide-id={slide.id}
              title="已隐藏：放映 / 打印 / HTML 导出会跳过这一页"
            >
              {hiddenEyeIcon(true)} 隐藏
            </span>
          ) : null}
          {/* Batch 6：未解决评论角标（右上角）。 */}
          {commentBadges[slide.id] > 0 ? (
            <span
              className="slide-thumb-comments"
              data-testid="slides-comment-badge"
              data-slide-id={slide.id}
              data-count={commentBadges[slide.id]}
              title={`${commentBadges[slide.id]} 条未解决评论`}
            >
              💬{commentBadgeText(commentBadges[slide.id])}
            </span>
          ) : null}
        </button>
        {/* Batch 11：单页隐藏 / 显示切换（眼睛按钮；不嵌套在缩略图按钮里）。 */}
        <button
          type="button"
          className={`slide-thumb-eye ${hidden ? "is-hidden" : ""}`}
          data-testid="slide-hidden-toggle"
          data-slide-id={slide.id}
          data-hidden={hidden ? "1" : undefined}
          title={hidden ? "显示这一页" : "隐藏这一页（放映/打印/HTML 导出跳过）"}
          aria-label={hidden ? "显示这一页" : "隐藏这一页"}
          aria-pressed={hidden}
          onClick={(event) => {
            event.stopPropagation();
            onSetHidden([slide.id], !hidden);
          }}
        >
          {hiddenEyeIcon(hidden)}
        </button>
      </div>
    );
  };

  return (
    <aside className="slides-rail" aria-label="幻灯片缩略图">
      <div className="slides-rail-head">
        <strong>幻灯片</strong>
        <span className="office-hint" title={hiddenCount ? `${hiddenCount} 页隐藏（放映/打印/HTML 导出跳过）` : "全部页面可见"}>
          {deck.slides.length}
          {hiddenCount ? ` · ${hiddenCount} 隐藏` : ""}
        </span>
        {hasSections ? (
          <button
            type="button"
            className="office-btn ghost slides-section-add"
            data-testid="slides-section-add"
            title="新建一个分节并把当前页移入"
            aria-label="新建分节"
            onClick={onAddSection}
          >
            ＋ 节
          </button>
        ) : null}
      </div>
      <div className="slides-rail-list">
        {hasSections ? (
          groups.map((group) => {
            const groupCollapsed = collapsed.has(group.id);
            const defaultGroup = group.section === null;
            return (
              <div
                key={group.id}
                className={`slides-section ${dropTarget === group.id ? "drop-target" : ""} ${
                  sectionDropTarget === group.id ? "section-drop-target" : ""
                } ${draggingSectionId === group.id ? "section-dragging" : ""}`}
                data-testid={defaultGroup ? "slides-section-default" : "slides-section"}
                data-section-id={group.id}
                data-section-name={group.name}
              >
                <div
                  className="slides-section-head"
                  data-testid="slides-section-header"
                  title="拖拽幻灯片到节标题：移入该节末尾；拖动左侧 ⋮⋮ 可调整分节顺序"
                  onDragOver={(event) => {
                    // Batch 11：分节拖拽重排（未分节默认组固定排在最后，不作为落点）。
                    if (draggingSectionId) {
                      if (draggingSectionId === group.id || defaultGroup) return;
                      event.preventDefault();
                      event.stopPropagation();
                      try {
                        event.dataTransfer.dropEffect = "move";
                      } catch {
                        // ignore
                      }
                      setSectionDropTarget(group.id);
                      return;
                    }
                    if (!draggingSlideId) return;
                    event.preventDefault();
                    event.stopPropagation();
                    try {
                      event.dataTransfer.dropEffect = "move";
                    } catch {
                      // ignore
                    }
                    setDropTarget(group.id);
                  }}
                  onDragLeave={() => {
                    setDropTarget((current) => (current === group.id ? null : current));
                    setSectionDropTarget((current) => (current === group.id ? null : current));
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    // Batch 11：落点 = 目标节的位置（被拖节插到目标节之前）。
                    if (draggingSectionId) {
                      const from = draggingSectionId;
                      clearDragState();
                      if (from !== group.id && !defaultGroup) onReorderSection(from, group.id);
                      return;
                    }
                    const draggedId = draggingSlideId ?? event.dataTransfer.getData("text/plain");
                    clearDragState();
                    if (draggedId) onAssignSection(draggedId, group.section?.id ?? null);
                  }}
                >
                  {/* Batch 11：分节拖拽手柄（只有真实分节可拖；未分节默认组不可拖）。 */}
                  {!defaultGroup ? (
                    <span
                      className="slides-section-drag"
                      data-testid="slides-section-drag"
                      data-section-id={group.id}
                      draggable
                      title="拖动调整分节顺序"
                      aria-label="拖动调整分节顺序"
                      onDragStart={(event) => {
                        setDraggingSectionId(group.id);
                        setSectionDropTarget(null);
                        try {
                          event.dataTransfer.setData("text/plain", `section:${group.id}`);
                          event.dataTransfer.effectAllowed = "move";
                        } catch {
                          // ignore：本地状态仍然生效
                        }
                      }}
                      onDragEnd={() => {
                        setDraggingSectionId(null);
                        setSectionDropTarget(null);
                      }}
                    >
                      ⋮⋮
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="slides-section-collapse"
                    data-testid="slides-section-collapse"
                    data-section-id={group.id}
                    title={groupCollapsed ? "展开分节" : "折叠分节"}
                    aria-label={groupCollapsed ? "展开分节" : "折叠分节"}
                    aria-expanded={!groupCollapsed}
                    onClick={() => toggleCollapsed(group.id)}
                  >
                    {groupCollapsed ? "▸" : "▾"}
                  </button>
                  {defaultGroup ? (
                    <span className="slides-section-title" title="不属于任何分节的页">
                      {group.name}
                    </span>
                  ) : (
                    <input
                      className="office-input slides-section-name"
                      data-testid="slides-section-name"
                      data-section-id={group.id}
                      defaultValue={group.name}
                      title="重命名分节（回车或失焦保存）"
                      aria-label="分节名称"
                      maxLength={80}
                      onBlur={(event) => {
                        const name = event.currentTarget.value.trim();
                        if (name && name !== group.name) onRenameSection(group.id, name);
                        else event.currentTarget.value = group.name;
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") event.currentTarget.blur();
                        if (event.key === "Escape") {
                          event.currentTarget.value = group.name;
                          event.currentTarget.blur();
                        }
                      }}
                    />
                  )}
                  <span className="office-hint slides-section-count">{group.slides.length}</span>
                  {!defaultGroup ? (
                    <button
                      type="button"
                      className="slides-section-delete"
                      data-testid="slides-section-delete"
                      data-section-id={group.id}
                      title="删除分节（节内页会回到未分节，不会删除页）"
                      aria-label="删除分节"
                      onClick={() => onDeleteSection(group.id)}
                    >
                      ✕
                    </button>
                  ) : null}
                </div>
                <div
                  className="slides-section-slides"
                  data-testid="slides-section-slides"
                  data-section-id={group.id}
                  onDragOver={(event) => {
                    // Batch 11：分节拖拽也可以落在节内容区（等价于拖到节头）。
                    if (draggingSectionId) {
                      if (draggingSectionId === group.id || defaultGroup) return;
                      event.preventDefault();
                      event.stopPropagation();
                      setSectionDropTarget(group.id);
                      return;
                    }
                    if (!draggingSlideId) return;
                    event.preventDefault();
                    try {
                      event.dataTransfer.dropEffect = "move";
                    } catch {
                      // ignore
                    }
                    setDropTarget(group.id);
                  }}
                  onDragLeave={() => setDropTarget((current) => (current === group.id ? null : current))}
                  onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    if (draggingSectionId) {
                      const from = draggingSectionId;
                      clearDragState();
                      if (from !== group.id && !defaultGroup) onReorderSection(from, group.id);
                      return;
                    }
                    const draggedId = draggingSlideId ?? event.dataTransfer.getData("text/plain");
                    const groupIds = group.slides.map((item) => item.slide.id).filter((id) => id !== draggedId);
                    clearDragState();
                    // 拖到节的空白区域 = 追加到该节末尾（节内顺序由整稿页序决定）。
                    if (draggedId) onReorderSlide(draggedId, group.section?.id ?? null, groupIds.length);
                  }}
                >
                  {!groupCollapsed ? group.slides.map((item) => renderThumb(item.slide, item.index, group)) : null}
                  {group.slides.length === 0 ? <span className="office-hint slides-section-empty">（空节，可把页拖到这里）</span> : null}
                </div>
              </div>
            );
          })
        ) : (
          deck.slides.map((slide, index) => renderThumb(slide, index, groups[0]))
        )}
      </div>
      <div className="slides-rail-actions">
        <button type="button" className="office-btn primary" data-testid="slides-add-slide" title="新增幻灯片" onClick={onAdd}>
          ＋ 新增幻灯片
        </button>
        {hasSections ? (
          <button type="button" className="office-btn ghost" data-testid="slides-add-section" title="新建分节并把当前页移入" onClick={onAddSection}>
            ＋ 新建节
          </button>
        ) : null}
        {/* Batch 11：批量隐藏 / 显示所选页（Ctrl 或 Shift + 点击缩略图多选）。 */}
        {selectedSlideIds.length > 1 ? (
          <div className="slides-hidden-batch" data-testid="slides-hidden-batch">
            <span className="office-hint">已选 {selectedSlideIds.length} 页</span>
            <div className="slides-rail-row">
              <button
                type="button"
                className="office-btn ghost"
                data-testid="slides-hide-selected"
                title="隐藏所选幻灯片（放映/打印/HTML 导出跳过）"
                onClick={() => onSetHidden(selectedSlideIds, true)}
              >
                隐藏所选
              </button>
              <button
                type="button"
                className="office-btn ghost"
                data-testid="slides-show-selected"
                title="显示所选幻灯片"
                onClick={() => onSetHidden(selectedSlideIds, false)}
              >
                显示所选
              </button>
            </div>
          </div>
        ) : null}
        {/* Batch 11：「显示全部隐藏页」快捷键（没有隐藏页时不显示）。 */}
        {hiddenCount > 0 ? (
          <button
            type="button"
            className="office-btn ghost"
            data-testid="slides-show-all-hidden"
            title={`显示全部隐藏页（${hiddenCount} 页）`}
            onClick={onShowAllHidden}
          >
            👁 显示全部隐藏页（{hiddenCount}）
          </button>
        ) : null}
        <div className="slides-rail-row">
          <button
            type="button"
            className="office-btn ghost"
            title="上移（分节内）"
            aria-label="上移当前页"
            onClick={() => (hasSections ? onMoveInSection(activeSlideId, -1) : onMove(-1))}
            disabled={!canMoveUp}
          >
            ↑
          </button>
          <button
            type="button"
            className="office-btn ghost"
            title="下移（分节内）"
            aria-label="下移当前页"
            onClick={() => (hasSections ? onMoveInSection(activeSlideId, 1) : onMove(1))}
            disabled={!canMoveDown}
          >
            ↓
          </button>
          <button type="button" className="office-btn ghost" title="复制当前页" aria-label="复制当前页" onClick={onDuplicate}>
            复制
          </button>
          <button type="button" className="office-btn ghost danger" title="删除当前页" aria-label="删除当前页" onClick={onDelete}>
            删除
          </button>
        </div>
        {hasSections ? (
          <span className="office-hint slides-section-summary" data-testid="slides-section-summary" title="分节摘要">
            {sectionSummary(deck)}
          </span>
        ) : null}
      </div>
    </aside>
  );
}

export function OfficeEditor({ id, onClose, notify }: OfficeEditorProps) {
  const [deck, setDeck] = useState<DeckContent | null>(null);
  const deckRef = useRef<DeckContent | null>(null);
  const [item, setItem] = useState<DeckItemSummary | null>(null);
  const [title, setTitle] = useState("");
  const titleRef = useRef("");
  const [activeSlideId, setActiveSlideId] = useState("");
  const activeSlideRef = useRef("");
  const [selection, setSelection] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  /** 当前版本号（乐观并发）；展示在顶栏 data-testid="slides-revision"。 */
  const [revision, setRevision] = useState(1);
  const revisionRef = useRef(1);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [themeCatalog, setThemeCatalog] = useState<ThemeCatalog | null>(null);
  const [presenting, setPresenting] = useState(false);
  const [presentIndex, setPresentIndex] = useState(0);
  /**
   * Batch 11：放映用的可见页 deck（进入放映时过滤隐藏页）。
   * 页码 / 进度 / 演讲者视图的下一页都基于它，因此隐藏页会被整体跳过。
   */
  const [presentDeck, setPresentDeck] = useState<DeckContent | null>(null);
  /** 从顶栏「演讲者视图」进入时为 true（Presenter 打开控制台 + 观众窗口）。 */
  const [presenterInitial, setPresenterInitial] = useState(false);
  /** 顶栏按钮同步 window.open 得到的观众窗口（null = 被拦截，Presenter 自动退化为同窗口）。 */
  const [presenterWindow, setPresenterWindow] = useState<Window | null>(null);
  /** 母版 / 布局编辑面板。 */
  const [layoutEditorOpen, setLayoutEditorOpen] = useState(false);
  /** Batch 2：形状选择器（分组网格）与画布内表格编辑器。 */
  const [shapePickerOpen, setShapePickerOpen] = useState(false);
  const [tableEditingId, setTableEditingId] = useState<string | null>(null);
  /** 「预览动画」：递增 key + 目标页面 id，交给画布用 CSS 时间轴重播一次。 */
  const [animationPreview, setAnimationPreview] = useState<{ key: number; slideId: string }>({ key: 0, slideId: "" });
  /** Batch 3：动画时间轴抽屉。 */
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [showGrid, setShowGrid] = useState(false);
  // Batch 6：评论抽屉（独立表，不写 deck、不推进 revision）。
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentThreads, setCommentThreads] = useState<SlideCommentThread[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState("");
  /** Batch 8：AI 演示助手（只读调用；确认后再追加页面 / 填入备注，revision 语义不变）。 */
  const [aiOpen, setAiOpen] = useState(false);
  const [aiAction, setAiAction] = useState<SlidesAiAction>("outline");
  const [aiTopic, setAiTopic] = useState("");
  const [aiPages, setAiPages] = useState(AI_PAGE_COUNT_DEFAULT);
  const [aiInstruction, setAiInstruction] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState("");
  const [aiResult, setAiResult] = useState<SlidesAiResultState | null>(null);
  /** Batch 5：屏幕录制（getDisplayMedia + MediaRecorder，纯前端；停止后下载 .webm）。 */
  const recorder = useScreenRecorder(title.trim() || item?.title || "在线演示");
  const [printing, setPrinting] = useState(false);
  const [printNotes, setPrintNotes] = useState(PRINT_NOTES_DEFAULT);
  /** Batch 4：打印模式（每页一张 / 讲义 1/2/4/6 张 / 备注页）与讲义每页张数。 */
  const [printMode, setPrintMode] = useState<PrintMode>(PRINT_MODE_DEFAULT);
  const [printPerPage, setPrintPerPage] = useState<HandoutPerPage>(HANDOUT_DEFAULT_PER_PAGE);
  /** Batch 15：备注页 / 打印备注字号（小 / 中 / 大；仅前端打印参数，不持久化）。 */
  const [printNotesFont, setPrintNotesFont] = useState<NotesFontSize>(PRINT_NOTES_FONT_DEFAULT);
  /** Batch 16：打印主题（彩色 / 灰度 / 深色；仅打印层视觉，不写库、不影响 deck）。 */
  const [printTheme, setPrintTheme] = useState<PrintTheme>(PRINT_THEME_DEFAULT);
  /** Batch 16：快捷键总览弹层（? 打开；Esc 关闭并把焦点还给触发按钮）。 */
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [fitScale, setFitScale] = useState(0.6);
  const [manualZoom, setManualZoom] = useState<number | null>(null);
  const scale = manualZoom ?? fitScale;
  const [imageModal, setImageModal] = useState<{ open: boolean; targetElementId?: string; url: string; busy: boolean }>({
    open: false,
    url: "",
    busy: false,
  });
  const [elementMenu, setElementMenu] = useState<{ x: number; y: number; elementId: string } | null>(null);
  const [thumbMenu, setThumbMenu] = useState<{ x: number; y: number; slideId: string } | null>(null);
  const imageModalFileRef = useRef<HTMLInputElement | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [clipboard, setClipboard] = useState<SlideElement[]>([]);
  const [sizeModeCustom, setSizeModeCustom] = useState(false);
  const [customWidth, setCustomWidth] = useState("960");
  const [customHeight, setCustomHeight] = useState("540");

  const stageRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  /** Batch 16：进入放映的入口按钮（Esc / 退出后把焦点还给它，键盘用户不会丢焦点）。 */
  const presentEntryRef = useRef<HTMLElement | null>(null);
  /** Batch 16：两个放映入口按钮（点击 / 键盘触发都能准确记录焦点归属）。 */
  const presentButtonRef = useRef<HTMLButtonElement | null>(null);
  const presenterButtonRef = useRef<HTMLButtonElement | null>(null);
  /** Batch 16：打开快捷键总览前聚焦的元素（关闭后还原）。 */
  const shortcutsTriggerRef = useRef<HTMLElement | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDeckRef = useRef<DeckContent | null>(null);
  const savingRef = useRef(false);
  /** Batch 9：拖拽重排请求进行中，避免连续放下触发多次写请求。 */
  const slideDragBusyRef = useRef(false);
  /** Batch 11：分节拖拽重排请求进行中（同样避免连续放下触发多次写请求）。 */
  const sectionDragBusyRef = useRef(false);
  const historyRef = useRef<{ past: DeckContent[]; future: DeckContent[] }>({ past: [], future: [] });

  /** 同步当前 revision（ref 供异步回调读取，state 供 UI 显示）。 */
  const applyRevision = useCallback((next: unknown): number => {
    const normalized = normalizeRevision(next);
    revisionRef.current = normalized;
    setRevision(normalized);
    return normalized;
  }, []);

  /** 冲突重载后短暂显示「已刷新」，让用户知道刚才的保存被安全地放弃了。 */
  const markRefreshed = useCallback(() => {
    setSaveState("refreshed");
    if (refreshedTimerRef.current) clearTimeout(refreshedTimerRef.current);
    refreshedTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setSaveState((state) => (state === "refreshed" ? "saved" : state));
    }, REFRESHED_STATE_MS);
  }, []);

  useEffect(
    () => () => {
      if (refreshedTimerRef.current) clearTimeout(refreshedTimerRef.current);
    },
    [],
  );

  const activeSlide = useMemo(() => {
    if (!deck) return null;
    return deck.slides.find((slide) => slide.id === activeSlideId) ?? deck.slides[0] ?? null;
  }, [deck, activeSlideId]);
  const selectedElements = useMemo(
    () => (activeSlide ? activeSlide.elements.filter((element) => selection.includes(element.id)) : []),
    [activeSlide, selection],
  );
  /** 正在编辑的表格元素（Batch 2）。 */
  const tableEditingElement = useMemo(() => {
    if (!activeSlide || !tableEditingId) return null;
    const element = activeSlide.elements.find((entry) => entry.id === tableEditingId);
    return element && element.type === "table" ? element : null;
  }, [activeSlide, tableEditingId]);

  // ------------------------------------------------------------ 评论（Batch 6）
  /** 拉取评论线程列表；评论独立表，不参与 deck 的 revision 保存链路。 */
  const loadComments = useCallback(
    async (options: { silent?: boolean } = {}): Promise<void> => {
      if (!options.silent) setCommentsLoading(true);
      try {
        const threads = await fetchSlideComments(id);
        if (!mountedRef.current) return;
        setCommentThreads(threads);
        setCommentsError("");
      } catch (error) {
        if (!mountedRef.current) return;
        setCommentsError(error instanceof Error ? error.message : "加载评论失败");
      } finally {
        if (mountedRef.current) setCommentsLoading(false);
      }
    },
    [id],
  );

  useEffect(() => {
    void loadComments({ silent: true });
  }, [loadComments]);

  /** 本地过滤掉已删除页/元素的评论，避免保存完成前短暂显示孤儿线程。 */
  const visibleThreads = useMemo(
    () => (deck ? visibleCommentThreads(commentThreads, deck) : commentThreads),
    [commentThreads, deck],
  );
  const commentBadges = useMemo(() => unresolvedCountBySlide(visibleThreads), [visibleThreads]);
  const totalUnresolvedComments = useMemo(() => unresolvedRootCount(visibleThreads), [visibleThreads]);
  const activeCommentMarkers = useMemo(
    () => elementCommentMarkers(visibleThreads, activeSlideId),
    [visibleThreads, activeSlideId],
  );
  const themeOptions = useMemo<DeckTheme[]>(() => {
    if (themeCatalog?.themes.length) return themeCatalog.themes;
    return deck ? [deck.theme] : [];
  }, [themeCatalog, deck]);
  /**
   * 版式下拉：8 个内置版式 + `deck.customLayouts` 里的自定义版式（Batch 15）。
   * 内置标签仍优先用服务端 `/themes` 返回的 catalog（保持旧行为），自定义版式用用户命名。
   */
  const layoutOptions = useMemo<LayoutOption[]>(() => {
    if (!deck) {
      return FALLBACK_LAYOUTS.map((layout) => ({ id: layout.id, label: layout.label, custom: false }));
    }
    const options = buildLayoutOptions(deck);
    const catalog = themeCatalog?.layouts;
    if (catalog?.length) {
      for (const option of options) {
        if (option.custom) continue;
        const hit = catalog.find((layout) => layout.id === option.id);
        if (hit) option.label = hit.label;
      }
    }
    return options;
  }, [deck, themeCatalog]);
  const sizeOptions = themeCatalog?.sizes?.length ? themeCatalog.sizes : FALLBACK_SIZES;
  const canvasSize = deck?.size ?? { width: 960, height: 540 };
  const activeSizeId = deck ? sizeIdOf(deck.size, sizeOptions) : "16:9";
  /** Batch 8：AI 面板的当前页说明（「第 2 / 9 页 · 标题和内容」）。 */
  const aiSlideLabel = useMemo(() => {
    if (!deck || !activeSlide) return "";
    const index = deck.slides.findIndex((slide) => slide.id === activeSlide.id);
    const label = layoutOptions.find((layout) => layout.id === activeSlide.layout)?.label ?? activeSlide.layout;
    return `第 ${Math.max(0, index) + 1} / ${deck.slides.length} 页 · ${label}`;
  }, [deck, activeSlide, layoutOptions]);

  // ---------------------------------------------------------------- 加载
  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    setLoading(true);
    setLoadError("");
    Promise.all([getDeck(id), fetchThemes().catch(() => null)])
      .then(([detail, catalog]) => {
        if (cancelled) return;
        deckRef.current = detail.deck;
        setDeck(detail.deck);
        setItem(detail.item);
        applyRevision(detail.item.revision);
        setTitle(detail.item.title);
        titleRef.current = detail.item.title;
        setCustomWidth(String(detail.deck.size.width));
        setCustomHeight(String(detail.deck.size.height));
        const knownSizes = catalog?.sizes?.length ? catalog.sizes : FALLBACK_SIZES;
        setSizeModeCustom(sizeIdOf(detail.deck.size, knownSizes) === "custom");
        const firstSlideId = detail.deck.slides[0]?.id ?? "";
        setActiveSlideId((current) => (detail.deck.slides.some((slide) => slide.id === current) ? current : firstSlideId));
        setSaveState("saved");
        if (catalog) setThemeCatalog(catalog);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(error instanceof Error ? error.message : "无法打开演示");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      mountedRef.current = false;
    };
  }, [applyRevision, id]);

  /**
   * 409 冲突后的恢复：重新拉取最新 deck / item / revision，清空本地撤销栈，
   * 丢弃尚未保存的旧快照，并把状态标记为「已刷新」。
   * 返回最新 revision；拉取失败返回 null（保留错误状态，等用户重试）。
   */
  const reloadLatest = useCallback(async (): Promise<number | null> => {
    // 旧 revision 的重试必须停下：清 timer 与 pending 快照。
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingDeckRef.current = null;
    try {
      const detail = await getDeck(id);
      if (!mountedRef.current) return null;
      deckRef.current = detail.deck;
      setDeck(detail.deck);
      setItem(detail.item);
      setTitle(detail.item.title);
      titleRef.current = detail.item.title;
      setCustomWidth(String(detail.deck.size.width));
      setCustomHeight(String(detail.deck.size.height));
      if (!detail.deck.slides.some((slide) => slide.id === activeSlideRef.current)) {
        setActiveSlideId(detail.deck.slides[0]?.id ?? "");
      }
      // 过期快照不能再通过撤销写回去。
      historyRef.current = { past: [], future: [] };
      setHistoryVersion((value) => value + 1);
      setSelection([]);
      setEditingId(null);
      markRefreshed();
      return applyRevision(detail.item.revision);
    } catch (error) {
      if (!mountedRef.current) return null;
      setSaveState("error");
      notify(error instanceof Error ? `刷新最新版本失败：${error.message}` : "刷新最新版本失败", "error");
      return null;
    }
  }, [applyRevision, id, markRefreshed, notify]);

  useEffect(() => {
    activeSlideRef.current = activeSlideId;
  }, [activeSlideId]);

  // 切换页面后清掉上一次的动画预览，避免回到同一页时意外重播。
  useEffect(() => {
    setAnimationPreview({ key: 0, slideId: "" });
    setTableEditingId(null);
    setShapePickerOpen(false);
  }, [activeSlideId]);

  useEffect(() => {
    if (!activeSlide && deck?.slides.length) setActiveSlideId(deck.slides[0].id);
  }, [activeSlide, deck]);

  // 画布自适应：容器尺寸变化时按 deck.size 等比缩放。
  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const measure = (): void => {
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      setFitScale(
        clamp(
          Math.min((rect.width - 56) / canvasSize.width, (rect.height - 48) / canvasSize.height),
          0.08,
          1.25,
        ),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [loading, inspectorOpen, canvasSize.width, canvasSize.height]);

  // ---------------------------------------------------------------- 保存
  const flushSave = useCallback(async (): Promise<void> => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (savingRef.current) return;
    const snapshot = pendingDeckRef.current;
    if (!snapshot) return;
    pendingDeckRef.current = null;
    savingRef.current = true;
    setSaveState("saving");
    try {
      // 带上已知 revision：若别处已经改过，服务端返回 409 而不是让整稿覆盖。
      const result = await patchDeck(id, {
        deck: snapshot,
        title: titleRef.current.trim() || "未命名演示",
        expectedRevision: revisionRef.current,
      });
      if (!mountedRef.current) return;
      applyRevision(revisionFromResponse(result));
      if (result.item) {
        setItem(result.item);
        if (!titleRef.current.trim() && result.item.title) {
          titleRef.current = result.item.title;
          setTitle(result.item.title);
        }
      }
      if (!pendingDeckRef.current && result.deck) {
        deckRef.current = result.deck;
        setDeck(result.deck);
      }
      setSaveState(pendingDeckRef.current ? "dirty" : "saved");
    } catch (error) {
      if (!mountedRef.current) return;
      if (isRevisionConflict(error)) {
        // 停止用旧 revision 重试（pending 已在进入时取出并清空），改为拉取最新内容。
        notify(CONFLICT_NOTICE);
        await reloadLatest();
        return;
      }
      setSaveState("error");
      notify(error instanceof Error ? `保存失败：${error.message}` : "保存失败", "error");
    } finally {
      savingRef.current = false;
      if (pendingDeckRef.current && mountedRef.current) {
        saveTimerRef.current = setTimeout(() => void flushSave(), 300);
      }
    }
  }, [applyRevision, id, notify, reloadLatest]);

  const scheduleSave = useCallback(
    (next: DeckContent | null) => {
      pendingDeckRef.current = next;
      if (refreshedTimerRef.current) {
        clearTimeout(refreshedTimerRef.current);
        refreshedTimerRef.current = null;
      }
      setSaveState("dirty");
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        void flushSave();
      }, SAVE_DEBOUNCE_MS);
    },
    [flushSave],
  );

  useEffect(
    () => () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (pendingDeckRef.current) void flushSave();
    },
    // flushSave 内部使用 id 关闭；卸载时补一次保存，避免最后一笔修改丢失。
    [flushSave],
  );

  // ---------------------------------------------------------------- 历史记录
  const pushHistory = useCallback((snapshot: DeckContent) => {
    const history = historyRef.current;
    history.past.push(cloneDeck(snapshot));
    if (history.past.length > 80) history.past.shift();
    history.future = [];
    setHistoryVersion((value) => value + 1);
  }, []);

  const applyDeck = useCallback(
    (next: DeckContent, options: { history?: boolean; save?: boolean } = {}) => {
      const previous = deckRef.current;
      if (!previous) return;
      if (options.history !== false) pushHistory(previous);
      deckRef.current = next;
      setDeck(next);
      if (options.save !== false) scheduleSave(next);
    },
    [pushHistory, scheduleSave],
  );

  const mutateDeck = useCallback(
    (mutator: (draft: DeckContent) => void, options: { history?: boolean } = {}) => {
      const current = deckRef.current;
      if (!current) return;
      const next = cloneDeck(current);
      mutator(next);
      applyDeck(next, options);
    },
    [applyDeck],
  );

  const mutateSlide = useCallback(
    (mutator: (slide: Slide) => void, options: { history?: boolean } = {}) => {
      mutateDeck((draft) => {
        const slide = draft.slides.find((entry) => entry.id === activeSlideRef.current) ?? draft.slides[0];
        if (slide) mutator(slide);
      }, options);
    },
    [mutateDeck],
  );

  const undo = useCallback(() => {
    const history = historyRef.current;
    const previous = history.past.pop();
    if (!previous || !deckRef.current) return;
    history.future.push(cloneDeck(deckRef.current));
    deckRef.current = previous;
    setDeck(previous);
    if (!previous.slides.some((slide) => slide.id === activeSlideRef.current)) {
      setActiveSlideId(previous.slides[0]?.id ?? "");
    }
    setSelection([]);
    setEditingId(null);
    setHistoryVersion((value) => value + 1);
    scheduleSave(previous);
  }, [scheduleSave]);

  const redo = useCallback(() => {
    const history = historyRef.current;
    const next = history.future.pop();
    if (!next || !deckRef.current) return;
    history.past.push(cloneDeck(deckRef.current));
    deckRef.current = next;
    setDeck(next);
    setSelection([]);
    setEditingId(null);
    setHistoryVersion((value) => value + 1);
    scheduleSave(next);
  }, [scheduleSave]);

  /** 结构性操作（服务端生成版式/元素）：先落盘未保存的编辑，再采用服务端新 deck。 */
  const serverMutation = useCallback(
    async <T extends { deck: DeckContent; item?: DeckItemSummary; slide?: Slide; revision?: number }>(
      action: () => Promise<T>,
      options: { history?: boolean } = {},
    ): Promise<T | null> => {
      const current = deckRef.current;
      if (!current) return null;
      if (pendingDeckRef.current) await flushSave();
      if (options.history !== false) pushHistory(deckRef.current ?? current);
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      pendingDeckRef.current = null;
      setSaveState("saving");
      try {
        const result = await action();
        if (!mountedRef.current) return result;
        deckRef.current = result.deck;
        setDeck(result.deck);
        if (result.item) setItem(result.item);
        applyRevision(result.revision ?? revisionFromResponse(result));
        if (!result.deck.slides.some((slide) => slide.id === activeSlideRef.current)) {
          setActiveSlideId(result.deck.slides[0]?.id ?? "");
        }
        setSaveState("saved");
        return result;
      } catch (error) {
        if (!mountedRef.current) return null;
        if (isRevisionConflict(error)) {
          notify(CONFLICT_NOTICE);
          await reloadLatest();
          return null;
        }
        setSaveState("error");
        notify(error instanceof Error ? error.message : "操作失败", "error");
        return null;
      }
    },
    [applyRevision, flushSave, notify, pushHistory, reloadLatest],
  );

  // ---------------------------------------------------------------- 幻灯片操作
  const addSlideAction = useCallback(async () => {
    if (!deckRef.current) return;
    const currentIndex = deckRef.current.slides.findIndex((slide) => slide.id === activeSlideRef.current);
    const result = await serverMutation(() =>
      addSlide(id, { layout: "title_content", title: "新幻灯片", index: currentIndex + 1 }, revisionRef.current),
    );
    if (result?.slide) {
      setActiveSlideId(result.slide.id);
      setSelection([]);
      setEditingId(null);
    }
  }, [id, serverMutation]);

  const duplicateSlideAction = useCallback(async () => {
    if (!activeSlideRef.current) return;
    const result = await serverMutation(() => duplicateSlide(id, activeSlideRef.current, revisionRef.current));
    if (result?.slide) {
      setActiveSlideId(result.slide.id);
      setSelection([]);
    }
  }, [id, serverMutation]);

  const deleteSlideAction = useCallback(async () => {
    const current = deckRef.current;
    if (!current) return;
    if (current.slides.length <= 1) {
      notify("演示文稿至少保留一页", "error");
      return;
    }
    const result = await serverMutation(() => deleteSlide(id, activeSlideRef.current, revisionRef.current));
    if (result) {
      setSelection([]);
      setEditingId(null);
    }
  }, [id, notify, serverMutation]);

  // ------------------------------------------------------- AI 演示助手（Batch 8）
  /** 打开面板：记住上次主题；清空旧错误（结果保留，方便继续复制/追加）。 */
  const openAiPanel = useCallback(() => {
    setAiOpen(true);
    setAiError("");
    setAiTopic((previous) => previous.trim() || titleRef.current.trim() || "");
  }, []);

  /** 执行一次 AI 动作：先落盘未保存的编辑（服务端据此生成上下文），再只读调用端点。 */
  const runAiAction = useCallback(
    async (action: SlidesAiAction) => {
      if (aiLoading || aiBusy) return;
      const request = buildSlideAiRequest({
        action,
        topic: aiTopic,
        pages: aiPages,
        slideId: activeSlideRef.current,
        instruction: aiInstruction,
      });
      if (!request) {
        setAiError("未知的 AI 动作");
        return;
      }
      setAiLoading(true);
      setAiError("");
      setAiResult(null);
      try {
        if (pendingDeckRef.current) await flushSave();
        const response = await runSlideAi(id, request);
        if (!mountedRef.current) return;
        const normalized = aiResultFromResponse(response);
        if (response.action === "outline" && !normalized.slides.length) {
          setAiError("AI 没有返回可用的结构化大纲：请重试，或在主题里补充页数与结构要求。");
          return;
        }
        setAiResult(normalized);
      } catch (error) {
        if (!mountedRef.current) return;
        const message = error instanceof Error ? error.message : "AI 生成失败";
        setAiError(message);
        notify(message, "error");
      } finally {
        if (mountedRef.current) setAiLoading(false);
      }
    },
    [aiBusy, aiInstruction, aiLoading, aiPages, aiTopic, flushSave, id, notify],
  );

  /**
   * 把 outline 结果追加为新页面：逐页调用现有 `addSlide`（标题 + 要点 + 版式），
   * 每次写入都是正常 revision +1，不做任何特殊 revision 语义；中途失败保留已追加页并提示。
   */
  const appendAiOutline = useCallback(async () => {
    const result = aiResult;
    if (!result || result.action !== "outline" || aiBusy || aiLoading) return;
    const pages = outlineToSlideInputs(result.slides);
    if (!pages.length) return;
    const baseDeck = deckRef.current;
    if (!baseDeck) return;
    setAiBusy(true);
    setAiError("");
    let inserted = 0;
    let lastSlideId = "";
    try {
      if (pendingDeckRef.current) await flushSave();
      const currentDeck = deckRef.current ?? baseDeck;
      pushHistory(currentDeck);
      const currentIndex = currentDeck.slides.findIndex((slide) => slide.id === activeSlideRef.current);
      const startIndex = currentIndex < 0 ? currentDeck.slides.length - 1 : currentIndex;
      for (const [offset, page] of pages.entries()) {
        const mutation = await addSlide(
          id,
          { layout: page.layout, title: page.title, bullets: page.bullets, index: startIndex + 1 + offset },
          revisionRef.current,
        );
        deckRef.current = mutation.deck;
        setDeck(mutation.deck);
        if (mutation.item) setItem(mutation.item);
        applyRevision(mutation.revision ?? revisionFromResponse(mutation));
        lastSlideId = mutation.slide?.id ?? lastSlideId;
        inserted += 1;
      }
      if (lastSlideId) setActiveSlideId(lastSlideId);
      setSelection([]);
      setEditingId(null);
      setSaveState("saved");
      setAiOpen(false);
      notify(`已把 AI 大纲追加为 ${inserted} 个新页面`);
    } catch (error) {
      if (!mountedRef.current) return;
      if (isRevisionConflict(error)) {
        notify(CONFLICT_NOTICE);
        await reloadLatest();
      } else {
        const message = error instanceof Error ? error.message : "追加 AI 大纲失败";
        const detail = inserted > 0 ? `已追加 ${inserted} 页后失败：${message}` : message;
        setAiError(detail);
        notify(detail, "error");
      }
    } finally {
      if (mountedRef.current) setAiBusy(false);
    }
  }, [aiBusy, aiLoading, aiResult, applyRevision, flushSave, id, notify, pushHistory, reloadLatest]);

  /** 把 notes 结果填入当前页演讲者备注（走本地修改 + 自动保存，正常 revision +1）。 */
  const applyAiNotes = useCallback(() => {
    const result = aiResult;
    if (!result || result.action !== "notes") return;
    const notes = result.text.trim().slice(0, AI_NOTES_MAX);
    if (!notes) {
      setAiError("AI 返回的备注为空，无法填入");
      return;
    }
    mutateSlide((slide) => {
      slide.notes = notes;
    });
    setAiOpen(false);
    notify("已把 AI 结果填入当前页备注");
  }, [aiResult, mutateSlide, notify]);

  const copyAiResult = useCallback(async () => {
    const result = aiResult;
    if (!result) return;
    const text = result.action === "outline" ? outlineSummaryText(result.slides) : result.text;
    if (!text.trim()) {
      notify("没有可复制的内容", "error");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      notify("已复制 AI 结果");
    } catch {
      notify("复制失败，请手动选择结果文本复制", "error");
    }
  }, [aiResult, notify]);

  // ------------------------------------------------------------ 评论操作（Batch 6）
  const jumpToComment = useCallback((slideId: string, elementId?: string) => {
    setActiveSlideId(slideId);
    setEditingId(null);
    const slide = deckRef.current?.slides.find((entry) => entry.id === slideId);
    const target = elementId && slide?.elements.some((element) => element.id === elementId) ? elementId : undefined;
    setSelection(target ? [target] : []);
  }, []);

  const createCommentAction = useCallback(
    async (input: {
      slideId: string;
      elementId?: string;
      body: string;
      /** Batch 13：评论图片附件（≤4 张，本地上传 URL）。 */
      attachments?: SlideCommentAttachment[];
    }): Promise<boolean> => {
      try {
        await addSlideComment(id, input);
        await loadComments({ silent: true });
        notify(input.attachments?.length ? `评论已发表（含 ${input.attachments.length} 张图片）` : "评论已发表");
        return true;
      } catch (error) {
        notify(error instanceof Error ? error.message : "发表评论失败", "error");
        return false;
      }
    },
    [id, loadComments, notify],
  );

  const replyCommentAction = useCallback(
    async (parentId: string, body: string, attachments?: SlideCommentAttachment[]): Promise<boolean> => {
      try {
        await addSlideComment(id, {
          body,
          parentId,
          ...(attachments?.length ? { attachments } : {}),
        });
        await loadComments({ silent: true });
        notify(attachments?.length ? `已回复评论（含 ${attachments.length} 张图片）` : "已回复评论");
        return true;
      } catch (error) {
        notify(error instanceof Error ? error.message : "回复评论失败", "error");
        return false;
      }
    },
    [id, loadComments, notify],
  );

  const resolveCommentAction = useCallback(
    async (commentId: string, resolved: boolean): Promise<boolean> => {
      try {
        await updateSlideComment(id, commentId, { resolved });
        await loadComments({ silent: true });
        notify(resolved ? "评论已解决" : "评论已重新打开");
        return true;
      } catch (error) {
        notify(error instanceof Error ? error.message : "更新评论失败", "error");
        return false;
      }
    },
    [id, loadComments, notify],
  );

  const deleteCommentAction = useCallback(
    async (commentId: string): Promise<boolean> => {
      try {
        await deleteSlideComment(id, commentId);
        await loadComments({ silent: true });
        notify("评论已删除");
        return true;
      } catch (error) {
        notify(error instanceof Error ? error.message : "删除评论失败", "error");
        return false;
      }
    },
    [id, loadComments, notify],
  );

  const moveSlide = useCallback(
    (direction: -1 | 1) => {
      const current = deckRef.current;
      if (!current) return;
      const index = current.slides.findIndex((slide) => slide.id === activeSlideRef.current);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= current.slides.length) return;
      mutateDeck((draft) => {
        const [slide] = draft.slides.splice(index, 1);
        draft.slides.splice(target, 0, slide);
      });
    },
    [mutateDeck],
  );

  // -------------------------------------------------- 幻灯片分节（Batch 4）
  /** 新建节：把当前页移入；还没有分节时创建第一个分节。 */
  const addSectionAction = useCallback(() => {
    mutateDeck((draft) => {
      const slideId = activeSlideRef.current;
      const next = createSection(draft, slideId ? [slideId] : []);
      if (next.length) draft.sections = next;
    });
  }, [mutateDeck]);

  const renameSectionAction = useCallback(
    (sectionId: string, name: string) => {
      mutateDeck((draft) => {
        draft.sections = renameSection(draft, sectionId, name);
      });
    },
    [mutateDeck],
  );

  /** 删除节：节内页释放回「未分节」，不删除任何页。 */
  const deleteSectionAction = useCallback(
    (sectionId: string) => {
      mutateDeck((draft) => {
        const next = deleteSection(draft, sectionId);
        if (next.length) draft.sections = next;
        else delete draft.sections;
      });
    },
    [mutateDeck],
  );

  const assignSectionAction = useCallback(
    (slideId: string, sectionId: string | null) => {
      mutateDeck((draft) => {
        const next = assignSlideToSection(draft, slideId, sectionId);
        if (next.length) draft.sections = next;
        else delete draft.sections;
      });
    },
    [mutateDeck],
  );

  /** 节内上移 / 下移（同步整稿页序；没有同节相邻页时 no-op）。 */
  const moveSlideInSectionAction = useCallback(
    (slideId: string, direction: -1 | 1) => {
      mutateDeck((draft) => {
        const result = moveSlideInSection(draft, slideId, direction);
        if (!result) return;
        if (result.slides) draft.slides = result.slides;
        if (result.sections?.length) draft.sections = result.sections;
        else delete draft.sections;
      });
    },
    [mutateDeck],
  );

  // ------------------------------------------------- 隐藏幻灯片（Batch 11）
  /**
   * 切换若干页的隐藏状态（单页眼睛按钮 / 多选批量按钮共用）：
   * 只改本地 deck（`hidden` 字段）并走既有 800ms 整稿 PATCH + expectedRevision，
   * 隐藏页在放映 / 打印 / HTML 导出时跳过，PPTX 导出写成 PowerPoint 隐藏页。
   */
  const setSlidesHiddenAction = useCallback(
    (slideIds: string[], hidden: boolean) => {
      if (!slideIds.length) return;
      const current = deckRef.current;
      if (!current) return;
      const result = toggleSlidesHidden(current.slides, slideIds, hidden);
      if (!result.changed) {
        notify(hidden ? "所选幻灯片已经是隐藏状态" : "所选幻灯片已经是显示状态");
        return;
      }
      mutateDeck((draft) => {
        draft.slides = toggleSlidesHidden(draft.slides, slideIds, hidden).slides;
      });
      notify(hidden ? `已隐藏 ${result.affected.length} 页（放映/打印/HTML 导出会跳过）` : `已显示 ${result.affected.length} 页`);
    },
    [mutateDeck, notify],
  );

  /** 「显示全部隐藏页」：一次取消所有隐藏（同样只走整稿 PATCH）。 */
  const showAllHiddenAction = useCallback(() => {
    const current = deckRef.current;
    if (!current) return;
    const hidden = current.slides.filter((slide) => slide.hidden === true).map((slide) => slide.id);
    if (!hidden.length) {
      notify("没有隐藏的幻灯片");
      return;
    }
    mutateDeck((draft) => {
      draft.slides = toggleSlidesHidden(draft.slides, hidden, false).slides;
    });
    notify(`已显示全部 ${hidden.length} 页隐藏幻灯片`);
  }, [mutateDeck, notify]);

  // ------------------------------------------------- 拖拽重排（Batch 9）
  /**
   * 缩略图拖拽：先落盘未保存的编辑，本地乐观应用新顺序，再走既有写端点；
   * - 节内重排：`POST /slides/:id/slides/reorder`（服务端 reconcile 分节顺序）；
   * - 跨节移动：整稿 PATCH（分节存在 deck JSON 里），两者都带 `expectedRevision`。
   * 失败回滚到拖拽前的 deck 并给中文提示；409 冲突走统一重载逻辑。
   */
  const reorderSlideDragAction = useCallback(
    async (draggedSlideId: string, targetSectionId: string | null, targetIndex: number): Promise<void> => {
      if (!draggedSlideId || slideDragBusyRef.current) return;
      if (pendingDeckRef.current) await flushSave();
      const base = deckRef.current;
      if (!base) return;
      const result = dragSlideTo(base, draggedSlideId, { sectionId: targetSectionId, index: targetIndex });
      if (!result.changed) return;
      slideDragBusyRef.current = true;
      pushHistory(base);
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      pendingDeckRef.current = null;
      deckRef.current = result.deck;
      setDeck(result.deck);
      setSaveState("saving");
      try {
        const response = result.crossSection
          ? await patchDeck(id, { deck: result.deck, expectedRevision: revisionRef.current })
          : await reorderSlidesApi(id, result.order, revisionRef.current);
        if (!mountedRef.current) return;
        if (response.deck) {
          deckRef.current = response.deck;
          setDeck(response.deck);
        }
        if (response.item) setItem(response.item);
        applyRevision(revisionFromResponse(response));
        setSaveState("saved");
        notify(result.crossSection ? "已把幻灯片移入目标分节" : "已调整幻灯片顺序");
      } catch (error) {
        if (!mountedRef.current) return;
        // 失败回滚：恢复拖拽前的本地 deck，绝不让 UI 与服务器不一致。
        deckRef.current = base;
        setDeck(base);
        if (isRevisionConflict(error)) {
          notify(CONFLICT_NOTICE);
          await reloadLatest();
        } else {
          setSaveState("error");
          notify(error instanceof Error ? `幻灯片重排失败，已恢复原顺序：${error.message}` : "幻灯片重排失败，已恢复原顺序", "error");
        }
      } finally {
        slideDragBusyRef.current = false;
      }
    },
    [applyRevision, flushSave, id, notify, pushHistory, reloadLatest],
  );

  // ------------------------------------- 分节拖拽重排（Batch 11，整稿 PATCH）
  /**
   * 分节拖拽重排：分节顺序存在 `deck.sections`（数组顺序 = 左侧显示顺序 / PPTX 节顺序），
   * 因此走**整稿 PATCH**（带 expectedRevision）。与缩略图拖拽一样：先落盘未保存编辑 →
   * 本地乐观应用 → 保存成功采用服务端 deck；失败回滚到拖拽前并给中文提示（409 走重载）。
   */
  const reorderSectionDragAction = useCallback(
    async (fromSectionId: string, toSectionId: string): Promise<void> => {
      if (!fromSectionId || !toSectionId || fromSectionId === toSectionId || sectionDragBusyRef.current) return;
      if (pendingDeckRef.current) await flushSave();
      const base = deckRef.current;
      if (!base?.sections?.length) return;
      const nextSections = reorderSections(base.sections, fromSectionId, toSectionId);
      if (sameSectionOrder(base.sections, nextSections)) return;
      sectionDragBusyRef.current = true;
      pushHistory(base);
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      pendingDeckRef.current = null;
      const nextDeck: DeckContent = { ...base, sections: nextSections };
      deckRef.current = nextDeck;
      setDeck(nextDeck);
      setSaveState("saving");
      try {
        const response = await patchDeck(id, { deck: nextDeck, expectedRevision: revisionRef.current });
        if (!mountedRef.current) return;
        if (response.deck) {
          deckRef.current = response.deck;
          setDeck(response.deck);
        }
        if (response.item) setItem(response.item);
        applyRevision(revisionFromResponse(response));
        setSaveState("saved");
        notify("已调整分节顺序");
      } catch (error) {
        if (!mountedRef.current) return;
        // 失败回滚：恢复拖拽前的本地 deck（节顺序 / 页都不变）。
        deckRef.current = base;
        setDeck(base);
        if (isRevisionConflict(error)) {
          notify(CONFLICT_NOTICE);
          await reloadLatest();
        } else {
          setSaveState("error");
          notify(error instanceof Error ? `分节重排失败，已恢复原顺序：${error.message}` : "分节重排失败，已恢复原顺序", "error");
        }
      } finally {
        sectionDragBusyRef.current = false;
      }
    },
    [applyRevision, flushSave, id, notify, pushHistory, reloadLatest],
  );

  // ---------------------------------------------------------------- 元素操作
  const patchElement = useCallback(
    (elementId: string, patch: ElementPatch) => {
      mutateSlide((slide) => {
        const element = elementOfSlide(slide, elementId);
        if (!element) return;
        // animation: null 表示清除动画：删掉字段而不是留一个 null 在本地 deck 里。
        // Batch 2：表格列宽 / 图表调色板的 null 同样表示恢复默认（删字段）。
        const nextPatch: ElementPatch = { ...patch };
        if (patch.animation === null) {
          delete nextPatch.animation;
          delete element.animation;
        }
        if (patch.colWidths === null) {
          delete nextPatch.colWidths;
          delete (element as { colWidths?: number[] }).colWidths;
        }
        if (patch.colors === null) {
          delete nextPatch.colors;
          delete (element as { colors?: string[] }).colors;
        }
        // Batch 10：link: null 表示清除链接（删字段而不是留 null）。
        if (patch.link === null) {
          delete nextPatch.link;
          delete element.link;
        }
        if ("text" in patch && (patch.text === undefined || patch.text === "" || patch.text === null)) {
          delete nextPatch.text;
          delete (element as { text?: string }).text;
        }
        // Batch 10：用户显式修改文字样式 → 解除占位符继承（不再跟随母版样式）。
        if (isExplicitStylePatch(nextPatch)) detachPlaceholder(element);
        const geometryChanged = ["x", "y", "w", "h"].some((key) => patch[key] !== undefined);
        if (element.type === "group" && geometryChanged && patch.children === undefined) {
          const origin = { x: element.x, y: element.y, w: element.w, h: element.h };
          Object.assign(element, nextPatch);
          element.children = transformGroupChildren(element.children, origin, {
            x: element.x,
            y: element.y,
            w: element.w,
            h: element.h,
          });
          return;
        }
        Object.assign(element, nextPatch);
      });
    },
    [mutateSlide],
  );

  const transientPatches = useCallback(
    (updates: Array<{ id: string; patch: ElementPatch }>, options: { save?: boolean } = {}) => {
      const current = deckRef.current;
      if (!current) return;
      const slideId = activeSlideRef.current;
      const next: DeckContent = {
        ...current,
        slides: current.slides.map((slide) => {
          if (slide.id !== slideId) return slide;
          return {
            ...slide,
            elements: slide.elements.map((element) => {
              const update = updates.find((entry) => entry.id === element.id);
              if (!update) return element;
              const merged = { ...element, ...update.patch } as SlideElement;
              if ("text" in update.patch && !update.patch.text) {
                delete (merged as { text?: string }).text;
              }
              return merged;
            }),
          };
        }),
      };
      deckRef.current = next;
      setDeck(next);
      // 拖动/缩放过程中只更新本地 deck；结束时的 endCanvasInteraction 统一保存一次。
      if (options.save !== false) scheduleSave(next);
    },
    [scheduleSave],
  );

  /** 拖拽 / 缩放 / 旋转结束：本地修改已即时生效，这里只安排一次自动保存。 */
  const endCanvasInteraction = useCallback(() => {
    if (deckRef.current) scheduleSave(deckRef.current);
  }, [scheduleSave]);

  const patchSlide = useCallback(
    (patch: { layout?: string; background?: unknown; notes?: string; transition?: string }) => {
      mutateDeck((draft) => {
        const slide = draft.slides.find((entry) => entry.id === activeSlideRef.current) ?? draft.slides[0];
        if (!slide) return;
        if (patch.layout !== undefined) {
          const nextLayout = patch.layout as SlideLayoutId;
          if (nextLayout !== slide.layout) {
            // Batch 10：切换版式保留内容，只按新版式占位符更新 title/body 的位置尺寸与样式；
            // 缺少占位符时自动补一个（与服务器 updateSlide 的行为一致）。
            // Batch 15：nextLayout 可以是自定义版式 key（按 base 版式占位符 + 自定义样式）。
            Object.assign(
              slide,
              switchLayoutPlaceholders(slide, nextLayout, resolveLayoutStyle(draft, nextLayout), draft.size, draft),
            );
          }
        }
        if (patch.background === null) delete slide.background;
        else if (patch.background !== undefined) slide.background = patch.background as Slide["background"];
        if (patch.notes !== undefined) slide.notes = patch.notes;
        if (patch.transition !== undefined) slide.transition = patch.transition as Slide["transition"];
      });
    },
    [mutateDeck],
  );

  // ------------------------------------------------------ 动画时间轴（Batch 3）
  /** 时间轴行内改时长/延迟/「之后 / 同时」：本地即时修改 + 800ms 整稿自动保存。
   *  Batch 14：startMode 切换同样走这条整稿 PATCH + expectedRevision 链路。 */
  const patchTimelineAnimationAction = useCallback(
    (elementId: string, patch: { durationMs?: number; delayMs?: number; startMode?: AnimationStartMode }) => {
      mutateSlide((slide) => {
        const result = patchTimelineAnimation(slide, elementId, patch);
        if (result.changed) slide.elements = result.slide.elements;
      });
    },
    [mutateSlide],
  );

  /** 上移 / 下移：重写 order 后走同一条自动保存链路（revision 语义不变）。 */
  const reorderTimelineAction = useCallback(
    (elementId: string, direction: TimelineDirection) => {
      mutateSlide((slide) => {
        const result = reorderAnimation(slide, elementId, direction);
        if (result.changed) slide.elements = result.slide.elements;
      });
    },
    [mutateSlide],
  );

  /** 批量应用动画（画布选择或时间轴勾选的多个元素）。 */
  const applyTimelineAnimationAction = useCallback(
    (elementIds: string[], type: AnimationType) => {
      mutateSlide((slide) => {
        const result = applyAnimationToElements(slide, elementIds, type);
        if (result.changed) slide.elements = result.slide.elements;
      });
    },
    [mutateSlide],
  );

  /** 清除动画：传 ids 清除所选，不传清除本页全部。 */
  const clearTimelineAnimationsAction = useCallback(
    (elementIds?: string[]) => {
      mutateSlide((slide) => {
        const result = clearAnimations(slide, elementIds);
        if (result.changed) slide.elements = result.slide.elements;
      });
    },
    [mutateSlide],
  );

  /**
   * Batch 9：时间轴拖拽重排。只在同一动画分组内生效（跨组会被拒绝并中文提示）；
   * 重写 order 后与上移/下移完全同一条「整稿自动保存 + expectedRevision」链路。
   */
  const reorderTimelineDragAction = useCallback(
    (from: number, to: number) => {
      const current = deckRef.current;
      if (!current) return;
      const currentSlide = current.slides.find((slide) => slide.id === activeSlideRef.current) ?? current.slides[0];
      if (!currentSlide) return;
      const preview = reorderTimelineRows(timelineRows(currentSlide), from, to);
      if (!preview.changed) {
        if (preview.blocked) notify("动画时间轴不能跨分组拖拽：进入 / 强调 / 退出保持组内顺序", "error");
        return;
      }
      mutateSlide((slide) => {
        const next = applyTimelineOrder(slide, preview.orderedElementIds);
        slide.elements = next.elements;
      });
    },
    [mutateSlide, notify],
  );

  const setTextParagraphs = useCallback(
    (elementId: string, paragraphs: TextParagraph[]) => {
      transientPatches([{ id: elementId, patch: { paragraphs } }]);
    },
    [transientPatches],
  );

  const setShapeText = useCallback(
    (elementId: string, text: string) => {
      transientPatches([{ id: elementId, patch: { text: text ? text : undefined } }]);
    },
    [transientPatches],
  );

  const beginInteraction = useCallback(() => {
    if (deckRef.current) pushHistory(deckRef.current);
  }, [pushHistory]);

  const beginEditText = useCallback(
    (elementId: string | null) => {
      if (elementId && deckRef.current) pushHistory(deckRef.current);
      setEditingId(elementId);
    },
    [pushHistory],
  );

  /** Batch 2：打开表格编辑器（一次编辑会话只压一条撤销快照，输入过程中不反复入栈）。 */
  const openTableEditor = useCallback(
    (elementId: string) => {
      if (deckRef.current) pushHistory(deckRef.current);
      setSelection([elementId]);
      setEditingId(null);
      setShapePickerOpen(false);
      setTableEditingId(elementId);
    },
    [pushHistory],
  );

  const commitImageSrc = useCallback(
    async (src: string, targetElementId?: string) => {
      const cleaned = src.trim();
      if (!cleaned) {
        notify("请输入图片地址或选择本地图片", "error");
        return;
      }
      if (!/^https?:\/\//i.test(cleaned) && !/^data:image\//i.test(cleaned)) {
        notify("图片地址需以 http(s):// 或 data:image/ 开头", "error");
        return;
      }
      if (targetElementId) {
        patchElement(targetElementId, { src: cleaned });
        setImageModal({ open: false, url: "", busy: false });
        notify("已替换图片");
        return;
      }
      if (!activeSlideRef.current) return;
      const result = await serverMutation(() =>
        addElements(id, activeSlideRef.current, [{ type: "image", src: cleaned }], revisionRef.current),
      );
      if (result?.elements?.[0]) setSelection([result.elements[0].id]);
      setImageModal({ open: false, url: "", busy: false });
    },
    [id, notify, patchElement, serverMutation],
  );

  const insertImageFile = useCallback(
    async (file: File, targetElementId?: string) => {
      if (!file.type.startsWith("image/")) {
        notify("请选择 PNG / JPG / WebP / GIF / SVG 图片文件", "error");
        return;
      }
      setImageModal((prev) => (prev.open ? { ...prev, busy: true } : prev));
      try {
        const dataUrl = await readSlideImageFileAsDataUrl(file);
        await commitImageSrc(dataUrl, targetElementId);
      } catch (error) {
        notify(error instanceof Error ? error.message : "读取图片失败", "error");
        setImageModal((prev) => (prev.open ? { ...prev, busy: false } : prev));
      }
    },
    [commitImageSrc, notify],
  );

  const insertElement = useCallback(
    async (kind: string) => {
      if (!activeSlideRef.current) return;
      setShapePickerOpen(false);
      if (kind === "image") {
        setImageModal({ open: true, url: "", busy: false });
        return;
      }
      const element = defaultElementFor(kind);
      const result = await serverMutation(() => addElements(id, activeSlideRef.current, [element], revisionRef.current));
      if (result?.elements?.[0]) setSelection([result.elements[0].id]);
    },
    [id, serverMutation],
  );

  const deleteSelection = useCallback(() => {
    if (!selection.length) return;
    const current = deckRef.current?.slides.find((slide) => slide.id === activeSlideRef.current);
    const selected = current?.elements.filter((element) => selection.includes(element.id)) ?? [];
    // Batch 13：锁定元素不可删除；批量删除只处理未锁定元素并提示跳过数量。
    const targets = selected.filter(canEditElement);
    const skipped = selected.length - targets.length;
    if (!targets.length) {
      notify("选中的元素已全部锁定，无法删除（按 L 解锁后再删）", "error");
      return;
    }
    mutateSlide((slide) => {
      slide.elements = slide.elements.filter((element) => !targets.some((target) => target.id === element.id));
    });
    setSelection([]);
    setEditingId(null);
    if (skipped) notify(lockedSkipNotice(skipped, "删除"), "error");
  }, [mutateSlide, notify, selection]);

  const duplicateSelection = useCallback(() => {
    if (!selection.length) return;
    const copies: SlideElement[] = [];
    const size = deckRef.current?.size ?? { width: 960, height: 540 };
    mutateSlide((slide) => {
      normalizeZ(slide);
      const used = new Set(slide.elements.map((element) => element.id));
      const source = slide.elements.filter((element) => selection.includes(element.id));
      for (const element of source) {
        const copy = cloneElementTree(element, used);
        copy.x = clamp(copy.x + 24, 0, size.width);
        copy.y = clamp(copy.y + 24, 0, size.height);
        copy.z = slide.elements.length + copies.length;
        copies.push(copy);
        slide.elements.push(copy);
      }
    });
    setSelection(copies.map((element) => element.id));
  }, [mutateSlide, selection]);

  // ---------------------------------------------------------------- 元素锁定（Batch 13）
  /**
   * 批量锁定 / 解锁选中元素（属性面板按钮与 L 快捷键共用）：
   * 只本地改 deck 的 `locked` 字段并走既有 800ms 整稿自动保存，revision 语义不变；
   * 复制页 / 复制元素 / 复制整稿保留锁定，放映 / 打印 / 导出不受影响。
   */
  const setSelectionLocked = useCallback(
    (locked: boolean) => {
      if (!selection.length) return;
      const current = deckRef.current?.slides.find((slide) => slide.id === activeSlideRef.current);
      const selected = current?.elements.filter((element) => selection.includes(element.id)) ?? [];
      const changed = selected.filter((element) => (element.locked === true) !== locked);
      if (!changed.length) {
        notify(locked ? "选中的元素已经是锁定状态" : "选中的元素已经是未锁定状态");
        return;
      }
      mutateSlide((slide) => {
        for (const element of slide.elements) {
          if (!selection.includes(element.id)) continue;
          if (locked) element.locked = true;
          else delete element.locked;
        }
      });
      notify(lockActionNotice(locked ? changed.length : 0, locked ? 0 : changed.length));
    },
    [mutateSlide, notify, selection],
  );

  /** L 快捷键：选中元素全部锁定 → 解锁，否则全部锁定。 */
  const toggleSelectionLock = useCallback(() => {
    setSelectionLocked(nextLockValue(selectedElements));
  }, [selectedElements, setSelectionLocked]);

  // ---------------------------------------------------------------- 对齐/分布/层级
  const alignSelection = useCallback(
    (mode: AlignMode) => {
      if (!selectedElements.length) return;
      // Batch 13：批量对齐跳过锁定元素（锁定元素选中后不可移动）。
      const editableIds = selectedElements.filter(canEditElement).map((element) => element.id);
      const skipped = selectedElements.length - editableIds.length;
      if (!editableIds.length) {
        notify("选中的元素已全部锁定，无法对齐（按 L 解锁）", "error");
        return;
      }
      const size = deckRef.current?.size ?? { width: 960, height: 540 };
      mutateSlide((slide) => {
        const elements = slide.elements.filter((element) => editableIds.includes(element.id));
        if (!elements.length) return;
        if (elements.length === 1) {
          const element = elements[0];
          let nextX = element.x;
          let nextY = element.y;
          if (mode === "left") nextX = 0;
          if (mode === "center-h") nextX = round((size.width - element.w) / 2);
          if (mode === "right") nextX = size.width - element.w;
          if (mode === "top") nextY = 0;
          if (mode === "center-v") nextY = round((size.height - element.h) / 2);
          if (mode === "bottom") nextY = size.height - element.h;
          moveElement(element, nextX, nextY);
          return;
        }
        const minX = Math.min(...elements.map((element) => element.x));
        const maxX = Math.max(...elements.map((element) => element.x + element.w));
        const minY = Math.min(...elements.map((element) => element.y));
        const maxY = Math.max(...elements.map((element) => element.y + element.h));
        for (const element of elements) {
          let nextX = element.x;
          let nextY = element.y;
          if (mode === "left") nextX = minX;
          if (mode === "right") nextX = maxX - element.w;
          if (mode === "center-h") nextX = round((minX + maxX) / 2 - element.w / 2);
          if (mode === "top") nextY = minY;
          if (mode === "bottom") nextY = maxY - element.h;
          if (mode === "center-v") nextY = round((minY + maxY) / 2 - element.h / 2);
          moveElement(element, nextX, nextY);
        }
      });
      if (skipped) notify(lockedSkipNotice(skipped, "对齐"), "error");
    },
    [mutateSlide, notify, selectedElements],
  );

  const distributeSelection = useCallback(
    (axis: DistributeAxis) => {
      // Batch 13：等距分布跳过锁定元素（锁定元素选中后不可移动）。
      const editableIds = selectedElements.filter(canEditElement).map((element) => element.id);
      const skipped = selectedElements.length - editableIds.length;
      if (editableIds.length < 3) {
        notify(
          skipped
            ? `等距分布至少需要选中 3 个未锁定元素（已跳过 ${skipped} 个锁定元素，按 L 解锁）`
            : "等距分布至少需要选中 3 个元素",
          "error",
        );
        return;
      }
      mutateSlide((slide) => {
        const elements = slide.elements
          .filter((element) => editableIds.includes(element.id))
          .sort((a, b) => (axis === "horizontal" ? a.x - b.x : a.y - b.y));
        const first = elements[0];
        const last = elements[elements.length - 1];
        if (axis === "horizontal") {
          const total = last.x + last.w - first.x;
          const used = elements.reduce((sum, element) => sum + element.w, 0);
          const gap = (total - used) / (elements.length - 1);
          let cursor = first.x;
          for (const element of elements) {
            moveElement(element, round(cursor), element.y);
            cursor += element.w + gap;
          }
        } else {
          const total = last.y + last.h - first.y;
          const used = elements.reduce((sum, element) => sum + element.h, 0);
          const gap = (total - used) / (elements.length - 1);
          let cursor = first.y;
          for (const element of elements) {
            moveElement(element, element.x, round(cursor));
            cursor += element.h + gap;
          }
        }
      });
      if (skipped) notify(lockedSkipNotice(skipped, "等距分布"), "error");
    },
    [mutateSlide, notify, selectedElements],
  );

  const changeLayer = useCallback(
    (action: LayerAction) => {
      if (!selection.length) return;
      // Batch 13：层叠操作跳过锁定元素（锁定元素选中后不可改层级）。
      const editableIds = selectedElements.filter(canEditElement).map((element) => element.id);
      const skipped = selectedElements.length - editableIds.length;
      if (!editableIds.length) {
        notify("选中的元素已全部锁定，无法调整层级（按 L 解锁）", "error");
        return;
      }
      mutateSlide((slide) => {
        normalizeZ(slide);
        const targets = slide.elements.filter((element) => editableIds.includes(element.id));
        if (action === "front") {
          const maxZ = Math.max(...slide.elements.map((element) => element.z), 0);
          targets.forEach((element) => {
            element.z = maxZ + 1;
          });
        } else if (action === "back") {
          const minZ = Math.min(...slide.elements.map((element) => element.z), 0);
          targets.forEach((element) => {
            element.z = minZ - 1;
          });
        } else {
          const sorted = [...slide.elements].sort((a, b) => a.z - b.z);
          for (const target of targets) {
            const index = sorted.indexOf(target);
            const swapIndex = action === "forward" ? index + 1 : index - 1;
            if (swapIndex < 0 || swapIndex >= sorted.length) continue;
            const other = sorted[swapIndex];
            const tmp = target.z;
            target.z = other.z;
            other.z = tmp;
            sorted[index] = other;
            sorted[swapIndex] = target;
          }
        }
        normalizeZ(slide);
      });
      if (skipped) notify(lockedSkipNotice(skipped, "调整层级"), "error");
    },
    [mutateSlide, notify, selectedElements],
  );

  // ---------------------------------------------------------------- 主题/导出/放映
  const applyTheme = useCallback(
    async (themeName: string) => {
      await serverMutation(() => patchDeck(id, { theme: themeName, expectedRevision: revisionRef.current }));
    },
    [id, serverMutation],
  );

  /**
   * Batch 12：deck 级「放映与页码」设置（页码显示 / 起始编号 / 自动放映默认值）。
   * 只改本地 deck 并走既有 800ms 整稿 PATCH 自动保存——不新增端点、不新增工具；
   * 撤销/重做与 revision 语义不变。
   */
  const patchDeckSettings = useCallback(
    (patch: DeckSettingsPatch) => {
      mutateDeck((draft) => applyDeckSettings(draft, patch));
    },
    [mutateDeck],
  );

  /**
   * 收藏只改 meta、不覆盖本地 deck：带上当前 revision，成功后只同步 item 与
   * 新 revision（未保存的本地编辑之后会以新 revision 正常保存）。
   */
  const toggleStar = useCallback(async () => {
    try {
      const result = await patchDeck(id, { starred: !item?.starred, expectedRevision: revisionRef.current });
      if (!mountedRef.current) return;
      if (result.item) setItem(result.item);
      applyRevision(revisionFromResponse(result));
    } catch (error) {
      if (!mountedRef.current) return;
      if (isRevisionConflict(error)) {
        notify(CONFLICT_NOTICE);
        await reloadLatest();
        return;
      }
      notify(error instanceof Error ? error.message : "操作失败", "error");
    }
  }, [applyRevision, id, item?.starred, notify, reloadLatest]);

  const exportFile = useCallback(
    async (format: "pptx" | "html") => {
      try {
        notify(format === "pptx" ? "正在生成 PPTX…" : "正在生成 HTML…");
        // Batch 16：HTML 导出带上当前打印主题，让导出文件的「打印」与编辑器一致。
        await downloadDeck(
          id,
          format,
          titleRef.current || item?.title || "演示文稿",
          format === "html" ? { printTheme } : {},
        );
      } catch (error) {
        notify(error instanceof Error ? error.message : "导出失败", "error");
      }
    },
    [id, item?.title, notify, printTheme],
  );

  /** 开始放映：presenter=true 时打开演讲者视图（观众窗口 + 控制台）。 */
  const beginPresent = useCallback(
    (presenter: boolean) => {
      const current = deckRef.current;
      if (!current || !activeSlideRef.current) return;
      // Batch 16：记录入口按钮，退出放映（Esc / 关闭）后把焦点还回去。
      if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
        presentEntryRef.current = document.activeElement;
      }
      // Batch 11：进入放映时过滤隐藏页。页码 / 进度 / 演讲者视图的下一页都基于可见页，
      // 因此隐藏页会被整体跳过；当前页被隐藏时从第一张可见页开始。
      const visible = visibleSlides(current.slides);
      if (!visible.length) {
        notify("所有幻灯片都已隐藏：请先取消隐藏再放映", "error");
        return;
      }
      const index = Math.max(0, presentationStartIndex(current.slides, activeSlideRef.current));
      // window.open 必须在用户手势内同步调用，否则会被浏览器拦截。
      const popup = presenter ? openAudienceWindow(titleRef.current.trim() || item?.title || "在线演示") : null;
      setPresentDeck({ ...current, slides: visible });
      setPresentIndex(index);
      setPresenterInitial(presenter);
      setPresenterWindow(popup);
      setPresenting(true);
    },
    [item?.title, notify],
  );
  const startPresent = useCallback(() => {
    presentEntryRef.current =
      presentButtonRef.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    beginPresent(false);
  }, [beginPresent]);
  const startPresenter = useCallback(() => {
    presentEntryRef.current =
      presenterButtonRef.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    beginPresent(true);
  }, [beginPresent]);
  const exitPresentation = useCallback(() => {
    setPresenting(false);
    setPresenterInitial(false);
    setPresenterWindow(null);
    setPresentDeck(null);
    // Batch 16：Esc / 退出按钮后焦点回到放映入口（键盘用户可以继续用 Tab 操作工具栏）。
    const entry = presentEntryRef.current;
    presentEntryRef.current = null;
    requestAnimationFrame(() => {
      if (entry && entry.isConnected) entry.focus({ preventScroll: true });
    });
  }, []);

  // ------------------------------------------------------- 母版 / 布局编辑
  const patchLayoutStyle = useCallback(
    (layoutId: SlideLayoutId, patch: Record<string, unknown>) => {
      mutateDeck((draft) => {
        if (isCustomLayoutId(layoutId)) {
          // Batch 15：自定义版式样式写在 deck.customLayouts；背景 / 强调色跟随 base 版式。
          if (!applyCustomLayoutStylePatch(draft, layoutId, patch)) return;
          applyPlaceholderInheritance(draft);
          return;
        }
        const next = mergeLayoutStyle(draft.layouts?.[layoutId], patch);
        const layouts = { ...(draft.layouts ?? {}) };
        if (hasLayoutStyle(next)) layouts[layoutId] = next;
        else delete layouts[layoutId];
        if (Object.keys(layouts).length) draft.layouts = layouts;
        else delete draft.layouts;
        // Batch 10：占位符元素即时同步新的标题/正文样式（地理位置只在新建/切换版式时写）。
        applyPlaceholderInheritance(draft);
      });
    },
    [mutateDeck],
  );

  const applyLayoutScopeAction = useCallback(
    (layoutId: SlideLayoutId, scope: LayoutApplyScope) => {
      mutateDeck((draft) => {
        draft.slides = applyLayoutToSlides(
          draft.slides,
          layoutId,
          scope,
          activeSlideRef.current,
          resolveLayoutStyle(draft, layoutId),
          draft.theme,
        );
      });
      notify(scope === "page" ? "已将布局样式应用到本页" : scope === "layout" ? "已应用到同版式的所有页面" : "已应用到全部页面");
    },
    [mutateDeck, notify],
  );

  const resetLayoutAction = useCallback(
    (layoutId: SlideLayoutId) => {
      if (isCustomLayoutId(layoutId)) {
        notify("自定义版式请直接编辑样式，或用「删除版式」重建；重置只适用于 8 个内置版式", "error");
        return;
      }
      mutateDeck((draft) => {
        if (!draft.layouts?.[layoutId]) return;
        const layouts = { ...draft.layouts };
        delete layouts[layoutId];
        if (Object.keys(layouts).length) draft.layouts = layouts;
        else delete draft.layouts;
      });
      notify(`已重置版式「${layoutLabel(deckRef.current ?? { customLayouts: undefined }, layoutId)}」的布局样式`);
    },
    [mutateDeck, notify],
  );

  // ------------------------------------------------------- 自定义版式（Batch 15）
  /** 从当前选中的版式（或其 base）克隆一个新自定义版式；命名由面板输入框收集。 */
  const createCustomLayoutAction = useCallback(
    async (baseLayout: SlideLayoutId, name: string) => {
      const current = deckRef.current;
      if (!current) return;
      const base = isCustomLayoutId(baseLayout) ? (current.customLayouts?.[baseLayout]?.base ?? "title_content") : baseLayout;
      const error = customLayoutCreateError(current, { name, base });
      if (error) {
        notify(error, "error");
        return;
      }
      const result = await serverMutation(() => createDeckLayout(id, { name: name.trim(), base }, revisionRef.current));
      if (result) notify(`已新建自定义版式「${name.trim()}」（基于「${layoutLabel(current, base)}」）`);
    },
    [id, notify, serverMutation],
  );

  /** 删除自定义版式：服务端在同一次事务里把使用它的页面回退到 base 版式。 */
  const deleteCustomLayoutAction = useCallback(
    async (layoutId: SlideLayoutId) => {
      const current = deckRef.current;
      if (!current || !isCustomLayoutId(layoutId)) return;
      const custom = current.customLayouts?.[layoutId];
      const used = current.slides.filter((slide) => slide.layout === layoutId).length;
      const result = await serverMutation(() => deleteDeckLayout(id, layoutId, revisionRef.current));
      if (result) {
        notify(`已删除自定义版式「${custom?.name ?? layoutId}」${used ? `，${used} 页已回退到「${layoutLabel(current, custom?.base ?? "title_content")}」` : ""}`);
      }
    },
    [id, notify, serverMutation],
  );

  /** 重命名自定义版式：key / base 不变，使用该版式的页面完全不受影响（Batch 15）。 */
  const renameCustomLayoutAction = useCallback(
    async (layoutId: SlideLayoutId, name: string) => {
      if (!isCustomLayoutId(layoutId)) return;
      const trimmed = name.trim();
      if (!trimmed) {
        notify("自定义版式名称不能为空", "error");
        return;
      }
      const result = await serverMutation(() => updateDeckLayout(id, layoutId, { name: trimmed }, revisionRef.current));
      if (result) notify(`已将自定义版式重命名为「${trimmed}」（使用该版式的页面不受影响）`);
    },
    [id, notify, serverMutation],
  );

  // 打印 / 讲义：先渲染 body 下的打印层（Portal），等一帧后再调用 window.print()，
  // 让浏览器把「每页一张幻灯片 + 可选备注」整体排版好；打印结束恢复页面标题。
  // Batch 15：打印参数（模式 / 每页张数 / 备注字号）先经 validatePrintOptions 校验，
  // 非法组合给出中文提示而不是打印出错误版式（参数仅前端使用，不写库）。
  // Batch 16：新增打印主题（color / gray / dark），非法值校验后回退 color。
  const startPrint = useCallback(() => {
    const validation = validatePrintOptions({
      mode: printMode,
      perPage: printPerPage,
      includeNotes: printNotes,
      notesFontSize: printNotesFont,
      theme: printTheme,
    });
    if (!validation.ok) {
      notify(`打印参数无效：${validation.errors.join("；")}`, "error");
      return;
    }
    setPrinting(true);
  }, [notify, printMode, printNotes, printNotesFont, printPerPage, printTheme]);
  useEffect(() => {
    if (!printing) return;
    const previousTitle = document.title;
    document.title = `${titleRef.current.trim() || "演示文稿"}-讲义`;
    const timer = setTimeout(() => {
      printDocument();
      document.title = previousTitle;
      setPrinting(false);
    }, 120);
    return () => {
      clearTimeout(timer);
      document.title = previousTitle;
    };
  }, [printing]);

  // ------------------------------------------------- 快捷键总览（Batch 16）
  /** `?` / 顶栏按钮打开快捷键总览；记录触发焦点。 */
  const openShortcuts = useCallback(() => {
    shortcutsTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setShortcutsOpen(true);
  }, []);
  /** 关闭快捷键总览并把焦点还给触发按钮（找不到时回到顶栏「⌨ 快捷键」）。 */
  const closeShortcuts = useCallback(() => {
    const trigger = shortcutsTriggerRef.current;
    shortcutsTriggerRef.current = null;
    setShortcutsOpen(false);
    requestAnimationFrame(() => {
      if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
    });
  }, []);

  const insertClipboard = useCallback(() => {
    if (!clipboard.length) return;
    const copies: SlideElement[] = [];
    const size = deckRef.current?.size ?? { width: 960, height: 540 };
    mutateSlide((slide) => {
      normalizeZ(slide);
      const used = new Set(slide.elements.map((element) => element.id));
      for (const source of clipboard) {
        const copy = cloneElementTree(source, used);
        copy.x = clamp(copy.x + 24, 0, size.width);
        copy.y = clamp(copy.y + 24, 0, size.height);
        copy.z = slide.elements.length + copies.length;
        copies.push(copy);
        slide.elements.push(copy);
      }
    });
    setSelection(copies.map((element) => element.id));
  }, [clipboard, mutateSlide]);

  // ---------------------------------------------------------------- 画布尺寸
  const applyCanvasSize = useCallback(
    (next: DeckSize) => {
      const current = deckRef.current;
      if (!current) return;
      if (current.size.width === next.width && current.size.height === next.height) return;
      applyDeck(scaleDeckToSize(current, next));
      setCustomWidth(String(next.width));
      setCustomHeight(String(next.height));
    },
    [applyDeck],
  );

  const applyCustomCanvasSize = useCallback(() => {
    const width = Math.round(Number(customWidth));
    const height = Math.round(Number(customHeight));
    const { minWidth, maxWidth, minHeight, maxHeight, minAspect, maxAspect } = CANVAS_SIZE_LIMITS;
    const aspect = width / Math.max(1, height);
    if (
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width < minWidth ||
      width > maxWidth ||
      height < minHeight ||
      height > maxHeight ||
      aspect < minAspect ||
      aspect > maxAspect
    ) {
      notify(`画布尺寸无效：宽 ${minWidth}–${maxWidth}、高 ${minHeight}–${maxHeight}，宽高比需在 ${minAspect}–${maxAspect} 之间`, "error");
      return;
    }
    applyCanvasSize({ width, height });
  }, [applyCanvasSize, customHeight, customWidth, notify]);

  // ---------------------------------------------------------------- 组合 / 取消组合
  const groupSelection = useCallback(async () => {
    if (!activeSlideRef.current) return;
    // Batch 13：锁定元素不能参与组合（组合会移动 / 缩放元素）；跳过并提示。
    const editableIds = selectedElements.filter(canEditElement).map((element) => element.id);
    const skipped = selectedElements.length - editableIds.length;
    if (editableIds.length < 2) {
      notify(
        skipped
          ? `请至少选中 2 个未锁定元素再组合（已跳过 ${skipped} 个锁定元素，按 L 解锁）`
          : "请至少选中 2 个元素再组合",
        "error",
      );
      return;
    }
    const result = await serverMutation(() => groupElements(id, activeSlideRef.current, editableIds, revisionRef.current));
    if (result?.group) {
      setSelection([result.group.id]);
      notify(`已组合 ${result.group.children.length} 个元素`);
      if (skipped) notify(lockedSkipNotice(skipped, "组合"), "error");
    }
  }, [id, notify, selectedElements, serverMutation]);

  const ungroupSelection = useCallback(async () => {
    const slide = deckRef.current?.slides.find((entry) => entry.id === activeSlideRef.current);
    const target = selection.length === 1 ? slide?.elements.find((element) => element.id === selection[0]) : undefined;
    if (!target || target.type !== "group") {
      notify("请先选中一个组合再取消组合", "error");
      return;
    }
    if (target.locked) {
      notify("该组合已锁定，无法取消组合（按 L 解锁后再操作）", "error");
      return;
    }
    const result = await serverMutation(() => ungroupElements(id, activeSlideRef.current, target.id, revisionRef.current));
    if (result?.elements) {
      setSelection(result.elements.map((element) => element.id));
      notify(`已取消组合，拆分为 ${result.elements.length} 个元素`);
    }
  }, [id, notify, selection, serverMutation]);

  const handleCanvasQuickAction = useCallback(
    (action: CanvasQuickAction) => {
      if (action === "align-left") alignSelection("left");
      else if (action === "align-center-h") alignSelection("center-h");
      else if (action === "align-top") alignSelection("top");
      else if (action === "distribute-h") distributeSelection("horizontal");
      else if (action === "group") void groupSelection();
      else if (action === "delete") deleteSelection();
    },
    [alignSelection, deleteSelection, distributeSelection, groupSelection],
  );

  useEffect(() => {
    if (!elementMenu && !thumbMenu) return;
    const dismiss = (): void => {
      setElementMenu(null);
      setThumbMenu(null);
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [elementMenu, thumbMenu]);

  useEffect(() => {
    const onPaste = (event: ClipboardEvent): void => {
      if (presenting || loading) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        Boolean(target?.isContentEditable)
      ) {
        return;
      }
      const files = Array.from(event.clipboardData?.files ?? []);
      const imgFile =
        files.find((f) => f.type.startsWith("image/")) ??
        Array.from(event.clipboardData?.items ?? [])
          .find((item) => item.kind === "file" && item.type.startsWith("image/"))
          ?.getAsFile() ??
        null;
      if (!imgFile) return;
      event.preventDefault();
      void insertImageFile(imgFile).then(() => notify("已从剪贴板粘贴图片"));
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [insertImageFile, loading, notify, presenting]);

  // ---------------------------------------------------------------- 快捷键
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (presenting) return;
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        Boolean(target?.isContentEditable);
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
        return;
      }
      if (mod && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void flushSave();
        return;
      }
      if (typing) return;
      // Batch 16：快捷键总览——`?` 打开；打开时 Esc / ? 关闭（焦点还给触发按钮）。
      if (shortcutsOpen) {
        if (event.key === "Escape" || isShortcutsOverlayKey(event)) {
          event.preventDefault();
          closeShortcuts();
        }
        return;
      }
      if (isShortcutsOverlayKey(event)) {
        event.preventDefault();
        openShortcuts();
        return;
      }
      if (mod && event.key === "0") {
        event.preventDefault();
        setManualZoom(null);
        return;
      }
      if (event.key === "Escape" && (elementMenu || thumbMenu || imageModal.open)) {
        event.preventDefault();
        setElementMenu(null);
        setThumbMenu(null);
        setImageModal({ open: false, url: "", busy: false });
        return;
      }
      // Batch 13：L 切换选中元素的锁定 / 解锁。
      if (!mod && event.key.toLowerCase() === "l" && selectedElements.length) {
        event.preventDefault();
        toggleSelectionLock();
        return;
      }
      if (mod && event.key.toLowerCase() === "g") {
        event.preventDefault();
        if (event.shiftKey) void ungroupSelection();
        else void groupSelection();
        return;
      }
      if (event.key === "Escape") {
        if (presenting) return;
        if (tableEditingId) setTableEditingId(null);
        else if (shapePickerOpen) setShapePickerOpen(false);
        else if (layoutEditorOpen) setLayoutEditorOpen(false);
        else if (editingId) setEditingId(null);
        else if (selection.length) setSelection([]);
        else if (inspectorOpen) setInspectorOpen(false);
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        if (selection.length) {
          event.preventDefault();
          deleteSelection();
        }
        return;
      }
      if (event.key.startsWith("Arrow") && selection.length) {
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
        const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
        const size = deckRef.current?.size ?? { width: 960, height: 540 };
        // Batch 13：方向键微调跳过锁定元素。
        const editableIds = selectedElements.filter(canEditElement).map((element) => element.id);
        const skipped = selectedElements.length - editableIds.length;
        if (!editableIds.length) {
          notify("选中的元素已全部锁定，无法移动（按 L 解锁）", "error");
          return;
        }
        mutateSlide(
          (slide) => {
            for (const element of slide.elements) {
              if (!editableIds.includes(element.id)) continue;
              moveElement(
                element,
                clamp(element.x + dx, 0, size.width),
                clamp(element.y + dy, 0, size.height),
              );
            }
          },
          { history: true },
        );
        if (skipped) notify(lockedSkipNotice(skipped, "方向键微调"), "error");
        return;
      }
      if (mod && event.key.toLowerCase() === "c" && selectedElements.length) {
        setClipboard(selectedElements.map((element) => JSON.parse(JSON.stringify(element)) as SlideElement));
        return;
      }
      if (mod && event.key.toLowerCase() === "v" && clipboard.length) {
        event.preventDefault();
        insertClipboard();
        return;
      }
      if (mod && event.key.toLowerCase() === "d" && selection.length) {
        event.preventDefault();
        duplicateSelection();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  // ---------------------------------------------------------------- 渲染
  if (loading) {
    return (
      <div className="slides-editor" data-testid="slides-editor">
        <div className="office-loading" role="status">
          <span className="office-spinner" aria-hidden /> 正在打开演示…
        </div>
      </div>
    );
  }

  if (loadError || !deck || !activeSlide) {
    return (
      <div className="slides-editor" data-testid="slides-editor">
        <div className="office-empty">
          <span className="office-empty-icon">🖼️</span>
          <strong>无法打开演示</strong>
          <p>{loadError || "演示不存在或已被删除。"}</p>
          <button type="button" className="office-btn" onClick={onClose}>
            返回列表
          </button>
        </div>
      </div>
    );
  }

  const history = historyRef.current;
  void historyVersion;
  const activeCount = deck.slides.length;
  const hiddenPages = hiddenSlideCount(deck.slides);
  // Batch 11：打印 / 讲义 / 备注页只输出可见页（隐藏页跳过）。
  const printSlides = printableSlides(deck.slides);
  // Batch 12：页码（deck 页序，隐藏页在编辑器里仍占页序；起始编号可自定义）。
  const activeSlideIndex = Math.max(0, deck.slides.findIndex((slide) => slide.id === activeSlide.id));
  const canvasPageNumber = showSlideNumbers(deck) ? pageNumberAt(deck, activeSlideIndex) : undefined;
  const printShowPageNumbers = showSlideNumbers(deck);

  return (
    <div className="slides-editor" data-testid="slides-editor">
      <header className="slides-editor-head">
        <button type="button" className="office-btn ghost" onClick={onClose} title="返回演示列表" aria-label="返回演示列表">
          ← 返回
        </button>
        <input
          className="office-editor-title slides-title-input"
          value={title}
          aria-label="演示标题"
          title="点击修改演示标题"
          onChange={(event) => {
            setTitle(event.target.value);
            titleRef.current = event.target.value;
            if (deckRef.current) scheduleSave(deckRef.current);
          }}
          onBlur={() => void flushSave()}
        />
        <span className={`office-save-state ${saveState}`} data-testid="slides-save-state" title="自动保存状态">
          {SAVE_STATE_LABEL[saveState]}
        </span>
        <span
          className="office-hint slides-revision"
          data-testid="slides-revision"
          title={`当前版本号 v${revision}：写请求会带上它，若内容已在别处更新则自动刷新而不会覆盖`}
        >
          v{revision}
        </span>
        <div className="slides-history">
          <button type="button" className="office-btn ghost icon" title="撤销（Ctrl+Z）" aria-label="撤销" onClick={undo} disabled={!history.past.length}>
            ↶
          </button>
          <button type="button" className="office-btn ghost icon" title="重做（Ctrl+Shift+Z）" aria-label="重做" onClick={redo} disabled={!history.future.length}>
            ↷
          </button>
        </div>
        <div className="slides-head-spacer" />
        <label className="slides-head-field" data-testid="slides-canvas-size" title="画布比例与尺寸（元素会按比例缩放）">
          <span>画布</span>
          <select
            className="office-select slides-size-select"
            aria-label="画布比例"
            value={sizeModeCustom ? "custom" : activeSizeId}
            onChange={(event) => {
              const value = event.target.value;
              if (value === "custom") {
                setSizeModeCustom(true);
                setCustomWidth(String(deck.size.width));
                setCustomHeight(String(deck.size.height));
                return;
              }
              const preset = sizeOptions.find((option) => option.id === value);
              if (!preset) return;
              setSizeModeCustom(false);
              applyCanvasSize({ width: preset.width, height: preset.height });
            }}
          >
            {sizeOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
            <option value="custom">自定义</option>
          </select>
        </label>
        {sizeModeCustom && (
          <span className="slides-size-custom">
            <input
              type="number"
              className="office-input slides-size-input"
              data-testid="slides-canvas-width"
              aria-label="画布宽度"
              title="画布宽度（480–1920）"
              value={customWidth}
              min={CANVAS_SIZE_LIMITS.minWidth}
              max={CANVAS_SIZE_LIMITS.maxWidth}
              onChange={(event) => setCustomWidth(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") applyCustomCanvasSize();
              }}
            />
            <span className="office-hint">×</span>
            <input
              type="number"
              className="office-input slides-size-input"
              data-testid="slides-canvas-height"
              aria-label="画布高度"
              title="画布高度（360–1200）"
              value={customHeight}
              min={CANVAS_SIZE_LIMITS.minHeight}
              max={CANVAS_SIZE_LIMITS.maxHeight}
              onChange={(event) => setCustomHeight(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") applyCustomCanvasSize();
              }}
            />
            <button type="button" className="office-btn ghost" title="应用自定义画布尺寸" aria-label="应用自定义画布尺寸" onClick={applyCustomCanvasSize}>
              应用
            </button>
          </span>
        )}
        <label className="slides-head-field" title="切换演示主题">
          <span>主题</span>
          <select
            className="office-select"
            aria-label="演示主题"
            value={deck.theme.name}
            onChange={(event) => void applyTheme(event.target.value)}
          >
            {themeOptions.map((theme) => (
              <option key={theme.name} value={theme.name}>
                {theme.name}
              </option>
            ))}
          </select>
        </label>
        <label className="slides-head-field" title="切换当前页版式">
          <span>版式</span>
          <select
            className="office-select"
            aria-label="当前页版式"
            value={activeSlide.layout}
            onChange={(event) => patchSlide({ layout: event.target.value })}
          >
            {layoutOptions.map((layout) => (
              <option key={layout.id} value={layout.id}>
                {layout.label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="office-btn ghost" title="显示/隐藏网格" aria-label="切换网格" onClick={() => setShowGrid((value) => !value)}>
          {showGrid ? "网格开" : "网格"}
        </button>
        <button
          type="button"
          className={`office-btn ghost ${inspectorOpen ? "active" : ""}`}
          title="显示/隐藏属性面板"
          aria-label="切换属性面板"
          onClick={() => setInspectorOpen((value) => !value)}
        >
          属性
        </button>
        <button
          type="button"
          className={`office-btn ghost ${layoutEditorOpen ? "active" : ""}`}
          data-testid="slides-layout-open"
          title={`母版布局编辑（当前版式：${layoutOptions.find((layout) => layout.id === activeSlide.layout)?.label ?? activeSlide.layout} · ${
            layoutStyleSummary(resolveLayoutStyle(deck, activeSlide.layout))
          }）`}
          aria-label="编辑母版布局"
          onClick={() => setLayoutEditorOpen((value) => !value)}
        >
          布局
        </button>
        <label className="slides-head-field" title="打印版式：每页一张幻灯片 / 讲义（每页 1/2/4/6 张）/ 备注页（幻灯片 + 备注全文）">
          <span>打印</span>
          <select
            className="office-select"
            data-testid="slides-print-mode"
            aria-label="打印模式"
            value={printMode}
            onChange={(event) => setPrintMode(event.target.value as PrintMode)}
          >
            {PRINT_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {PRINT_MODE_LABELS[mode]}
              </option>
            ))}
          </select>
        </label>
        {/* Batch 16：打印主题（彩色 / 灰度 / 深色）；只影响打印层视觉，不写库。 */}
        <label className="slides-head-field" title={PRINT_THEME_HINTS[printTheme]}>
          <span>主题</span>
          <select
            className="office-select"
            data-testid="slides-print-theme"
            aria-label="打印主题"
            title={PRINT_THEME_HINTS[printTheme]}
            value={printTheme}
            onChange={(event) => setPrintTheme(event.target.value as PrintTheme)}
          >
            {PRINT_THEMES.map((theme) => (
              <option key={theme} value={theme}>
                {PRINT_THEME_LABELS[theme]}
              </option>
            ))}
          </select>
        </label>
        {printMode === "handout" && (
          <label className="slides-head-field" title="讲义每页幻灯片张数">
            <span>每页</span>
            <select
              className="office-select"
              data-testid="slides-print-per-page"
              aria-label="讲义每页张数"
              value={printPerPage}
              onChange={(event) => setPrintPerPage(Number(event.target.value) as HandoutPerPage)}
            >
              {HANDOUT_PER_PAGE_OPTIONS.map((count) => (
                <option key={count} value={count}>
                  {count} 张
                </option>
              ))}
            </select>
          </label>
        )}
        {printMode === "notes" && (
          <label className="slides-head-field" title="备注页 / 打印备注的字号（小 / 中 / 大，仅打印参数不写库）">
            <span>备注字号</span>
            <select
              className="office-select"
              data-testid="slides-print-notes-font"
              aria-label="备注字号"
              value={printNotesFont}
              onChange={(event) => setPrintNotesFont(event.target.value as NotesFontSize)}
            >
              {PRINT_NOTES_FONT_SIZES.map((size) => (
                <option key={size} value={size}>
                  {PRINT_NOTES_FONT_LABELS[size]}
                </option>
              ))}
            </select>
          </label>
        )}
        {printMode !== "notes" && (
          <label className="slides-head-field slides-print-notes-field" title="打印 / 讲义时附上演讲者备注小字">
            <input
              type="checkbox"
              className="slides-print-notes-toggle"
              data-testid="slides-print-notes"
              checked={printNotes}
              onChange={(event) => setPrintNotes(event.target.checked)}
            />
            <span>备注</span>
          </label>
        )}
        <button
          type="button"
          className="office-btn"
          data-testid="slides-print"
          title={`${printModeHint(printMode, printPerPage, printNotes, printNotesFont, printTheme)}。${PRINT_THEME_HINTS[printTheme]}；在打印对话框里「另存为 PDF」即可导出`}
          aria-label="打印或另存为 PDF"
          onClick={startPrint}
        >
          🖨 打印
        </button>
        <button
          type="button"
          className="office-btn ghost"
          data-testid="slides-animation-preview"
          title="预览当前页的元素入场动画（按顺序播放一次）"
          aria-label="预览动画"
          disabled={!activeSlide.elements.some((element) => element.animation)}
          onClick={() => setAnimationPreview((previous) => ({ key: previous.key + 1, slideId: activeSlide.id }))}
        >
          ⚡ 预览动画
        </button>
        <button
          type="button"
          className={`office-btn ghost ${timelineOpen ? "active" : ""}`}
          data-testid="slides-timeline-open"
          title="动画时间轴：按顺序查看/重排动画，修改时长与延迟，批量应用或清除动画"
          aria-label="打开动画时间轴"
          aria-expanded={timelineOpen}
          onClick={() => setTimelineOpen((value) => !value)}
        >
          ⏱ 时间轴
        </button>
        <button
          type="button"
          className={`office-btn ghost ${commentsOpen ? "active" : ""}`}
          data-testid="slides-comments-toggle"
          title="幻灯片 / 元素评论线程（未解决 N 条；评论独立保存，不推进 revision）"
          aria-label="打开评论"
          aria-expanded={commentsOpen}
          onClick={() => {
            setCommentsOpen((value) => !value);
            if (!commentsOpen) void loadComments({ silent: true });
          }}
        >
          💬 评论{totalUnresolvedComments ? ` ${commentBadgeText(totalUnresolvedComments)}` : ""}
        </button>
        <button
          type="button"
          className={`office-btn ghost ${aiOpen ? "active" : ""}`}
          data-testid="slides-ai-toggle"
          title="AI 演示助手：生成大纲 / 演讲备注 / 设计建议 / 整稿摘要（只读生成，确认后才追加页面或填入备注）"
          aria-label="打开 AI 演示助手"
          aria-expanded={aiOpen}
          onClick={() => {
            if (aiOpen) setAiOpen(false);
            else openAiPanel();
          }}
        >
          ✨ AI
        </button>
        {/* Batch 16：快捷键总览（?）——放映 + 编辑快捷键合并清单。 */}
        <button
          type="button"
          className="office-btn ghost"
          data-testid="slides-shortcuts-toggle"
          title="键盘快捷键总览（?）"
          aria-label="打开快捷键总览"
          aria-haspopup="dialog"
          aria-expanded={shortcutsOpen}
          onClick={openShortcuts}
        >
          ⌨ 快捷键
        </button>
        <button type="button" className="office-btn" title="导出 HTML（默认跳过隐藏页）" aria-label="导出 HTML" onClick={() => void exportFile("html")}>
          HTML
        </button>
        <button type="button" className="office-btn" title="导出 PPTX" aria-label="导出 PPTX" onClick={() => void exportFile("pptx")}>
          导出 PPTX
        </button>
        <RecordingControls recorder={recorder} variant="editor" />
        <button
          type="button"
          className="office-btn ghost"
          data-testid="slides-presenter"
          ref={presenterButtonRef}
          title="演讲者视图：观众窗口放映 + 备注/计时器/下一页预览（P）"
          aria-label="打开演讲者视图"
          onClick={startPresenter}
        >
          🎤 演讲者视图
        </button>
        <button type="button" className="office-btn primary" data-testid="slides-present" ref={presentButtonRef} title="放映（从当前页开始）" aria-label="放映" onClick={startPresent}>
          ▶ 放映
        </button>
        <button
          type="button"
          className="office-btn ghost icon"
          title={item?.starred ? "取消收藏" : "收藏"}
          aria-label={item?.starred ? "取消收藏" : "收藏"}
          onClick={() => void toggleStar()}
        >
          {item?.starred ? "★" : "☆"}
        </button>
      </header>

      <div className="slides-body">
        <ThumbnailRail
          deck={deck}
          activeSlideId={activeSlide.id}
          onSelect={(slideId) => {
            setActiveSlideId(slideId);
            setSelection([]);
            setEditingId(null);
          }}
          onAdd={() => void addSlideAction()}
          onDuplicate={() => void duplicateSlideAction()}
          onDelete={() => void deleteSlideAction()}
          onMove={moveSlide}
          onMoveInSection={moveSlideInSectionAction}
          onReorderSlide={(draggedSlideId, targetSectionId, targetIndex) =>
            void reorderSlideDragAction(draggedSlideId, targetSectionId, targetIndex)
          }
          onAddSection={addSectionAction}
          onRenameSection={renameSectionAction}
          onDeleteSection={deleteSectionAction}
          onAssignSection={assignSectionAction}
          commentBadges={commentBadges}
          onSetHidden={setSlidesHiddenAction}
          onShowAllHidden={showAllHiddenAction}
          onReorderSection={(fromSectionId, toSectionId) => void reorderSectionDragAction(fromSectionId, toSectionId)}
          onThumbContextMenu={({ clientX, clientY, slideId }) => {
            setElementMenu(null);
            setThumbMenu({ x: clientX, y: clientY, slideId });
          }}
        />

        <main className="slides-stage">
          <div className="slides-insert-bar" role="toolbar" aria-label="插入元素">
            <span className="office-hint">插入：</span>
            {[
              ["text", "文本"],
              ["rect", "矩形"],
              ["ellipse", "椭圆"],
              ["line", "线条"],
              ["arrow", "箭头"],
              ["image", "图片"],
              ["table", "表格"],
              ["chart", "图表"],
            ].map(([kind, label]) => (
              <button key={kind} type="button" className="office-btn ghost" title={`插入${label}`} aria-label={`插入${label}`} onClick={() => void insertElement(kind)}>
                {label}
              </button>
            ))}
            <button
              type="button"
              className={`office-btn ghost ${shapePickerOpen ? "active" : ""}`}
              data-testid="slides-shape-picker-toggle"
              title="形状库（32 种，分组选择）"
              aria-label="打开形状库"
              aria-expanded={shapePickerOpen}
              onClick={() => setShapePickerOpen((value) => !value)}
            >
              ▦ 形状
            </button>
            <span className="slides-insert-spacer" />
            <span className="office-hint">
              第 {deck.slides.findIndex((slide) => slide.id === activeSlide.id) + 1} / {activeCount} 页
            </span>
            {shapePickerOpen && <ShapePicker onPick={(kind) => void insertElement(kind)} onClose={() => setShapePickerOpen(false)} />}
          </div>
          <div
            className="slides-stage-canvas"
            ref={stageRef}
            onWheel={(event) => {
              if (!(event.ctrlKey || event.metaKey)) return;
              event.preventDefault();
              const step = event.deltaY < 0 ? 0.1 : -0.1;
              setManualZoom((prev) => {
                const base = prev ?? fitScale;
                return Math.round(clamp(base + step, 0.25, 2) * 100) / 100;
              });
            }}
            onDragOver={(event) => {
              if (Array.from(event.dataTransfer?.types ?? []).includes("Files")) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
              }
            }}
            onDrop={(event) => {
              const files = Array.from(event.dataTransfer?.files ?? []).filter((f) => f.type.startsWith("image/"));
              if (!files.length) return;
              event.preventDefault();
              void insertImageFile(files[0]!).then(() => notify("已拖入图片"));
            }}
          >
            <SlideCanvas
              slide={activeSlide}
              theme={deck.theme}
              width={canvasSize.width}
              height={canvasSize.height}
              scale={scale}
              showGrid={showGrid}
              selection={selection}
              editingId={editingId}
              onSelect={setSelection}
              onBeginInteraction={beginInteraction}
              onTransientPatches={transientPatches}
              onInteractionEnd={endCanvasInteraction}
              onEditText={beginEditText}
              onTextChange={setTextParagraphs}
              onShapeTextChange={setShapeText}
              onElementContextMenu={({ clientX, clientY, elementId }) => {
                setThumbMenu(null);
                setElementMenu({ x: clientX, y: clientY, elementId });
              }}
              onQuickAction={handleCanvasQuickAction}
              onEditTable={(elementId) => openTableEditor(elementId)}
              animationPreviewKey={animationPreview.key}
              animationPreviewSlideId={animationPreview.slideId}
              commentMarkers={activeCommentMarkers}
              pageNumber={canvasPageNumber}
            />
          </div>
          <div className="slides-status">
            <span className="office-hint">
              {selection.length > 0
                ? `已选中 ${selection.length} 个元素（${selectedElements.map((element) => elementPlainText(element).slice(0, 12) || element.type).join("、")}）`
                : "单击选中，拖拽空白框选，双击编辑文本/形状/表格；Ctrl/Shift 多选；方向键微调；Ctrl+G 组合；L 锁定"}
            </span>
            {activeSlide.hidden ? (
              <span className="office-hint slides-hidden-active" data-testid="slides-hidden-active-hint" title="放映 / 打印 / HTML 导出会跳过这一页">
                🚫 当前页已隐藏（放映 / 打印 / HTML 导出跳过）
              </span>
            ) : null}
            <span className="slides-zoom-controls" data-testid="slides-zoom-controls" role="group" aria-label="画布缩放">
              <button
                type="button"
                className="office-btn ghost icon"
                data-testid="slides-zoom-out"
                title="缩小画布（Ctrl + 滚轮向下）"
                aria-label="缩小画布"
                onClick={() =>
                  setManualZoom((prev) => Math.round(clamp((prev ?? fitScale) - 0.1, 0.25, 2) * 100) / 100)
                }
              >
                －
              </button>
              <span className="slides-zoom-label" data-testid="slides-zoom-label" title="当前画布缩放比例">
                {Math.round(scale * 100)}%
              </span>
              <button
                type="button"
                className="office-btn ghost icon"
                data-testid="slides-zoom-in"
                title="放大画布（Ctrl + 滚轮向上）"
                aria-label="放大画布"
                onClick={() =>
                  setManualZoom((prev) => Math.round(clamp((prev ?? fitScale) + 0.1, 0.25, 2) * 100) / 100)
                }
              >
                ＋
              </button>
              <button
                type="button"
                className={`office-btn ghost ${manualZoom === null ? "active" : ""}`}
                data-testid="slides-zoom-fit"
                title="适应窗口（Ctrl+0）"
                onClick={() => setManualZoom(null)}
              >
                适应
              </button>
            </span>
            <span className="office-hint">
              {deck.size.width}×{deck.size.height} · 版式：{layoutOptions.find((layout) => layout.id === activeSlide.layout)?.label ?? activeSlide.layout}
              {hiddenPages ? ` · ${hiddenPages} 页隐藏` : ""}
            </span>
          </div>
        </main>

        {inspectorOpen && (
          <Inspector
            deck={deck}
            slide={activeSlide}
            selection={selectedElements}
            onPatchElement={patchElement}
            onPatchSlide={patchSlide}
            onPatchDeck={patchDeckSettings}
            onDeleteSelection={deleteSelection}
            onDuplicateSelection={duplicateSelection}
            onAlign={alignSelection}
            onDistribute={distributeSelection}
            onLayer={changeLayer}
            onGroup={() => void groupSelection()}
            onUngroup={() => void ungroupSelection()}
            onSetLocked={setSelectionLocked}
            onEditTable={(elementId) => openTableEditor(elementId)}
            onRequestImageModal={(targetId) => {
              const currentImg = activeSlide.elements.find((el) => el.id === targetId && el.type === "image");
              setImageModal({
                open: true,
                targetElementId: targetId,
                url: currentImg && currentImg.type === "image" && /^https?:\/\//i.test(currentImg.src) ? currentImg.src : "",
                busy: false,
              });
            }}
            onClose={() => setInspectorOpen(false)}
          />
        )}
      </div>

      {tableEditingElement && (
        <TableEditorPanel
          element={tableEditingElement}
          theme={deck.theme}
          onChange={(patch) => transientPatches([{ id: tableEditingElement.id, patch }])}
          onClose={() => setTableEditingId(null)}
        />
      )}

      {layoutEditorOpen && (
        <LayoutEditor
          deck={deck}
          activeSlide={activeSlide}
          onPatchLayout={patchLayoutStyle}
          onApplyScope={applyLayoutScopeAction}
          onResetLayout={resetLayoutAction}
          onCreateCustomLayout={createCustomLayoutAction}
          onDeleteCustomLayout={deleteCustomLayoutAction}
          onRenameCustomLayout={renameCustomLayoutAction}
          onClose={() => setLayoutEditorOpen(false)}
        />
      )}

      {commentsOpen && (
        <CommentsPanel
          deck={deck}
          threads={visibleThreads}
          loading={commentsLoading}
          error={commentsError}
          activeSlideId={activeSlide.id}
          elementId={selection.length === 1 ? selection[0] : undefined}
          onJump={jumpToComment}
          onCreate={createCommentAction}
          onReply={replyCommentAction}
          onResolve={resolveCommentAction}
          onDelete={deleteCommentAction}
          onRefresh={() => void loadComments()}
          onClose={() => setCommentsOpen(false)}
          notify={notify}
        />
      )}

      {aiOpen && (
        <SlidesAiPanel
          deckTitle={title.trim() || item?.title || "未命名演示"}
          slideLabel={aiSlideLabel}
          action={aiAction}
          topic={aiTopic}
          pages={aiPages}
          instruction={aiInstruction}
          loading={aiLoading}
          busy={aiBusy}
          error={aiError}
          result={aiResult}
          onActionChange={(next) => {
            setAiAction(next);
            setAiError("");
            setAiResult(null);
          }}
          onTopicChange={setAiTopic}
          onPagesChange={setAiPages}
          onInstructionChange={setAiInstruction}
          onRun={() => void runAiAction(aiAction)}
          onAppendOutline={() => void appendAiOutline()}
          onApplyNotes={applyAiNotes}
          onCopy={() => void copyAiResult()}
          onClose={() => setAiOpen(false)}
        />
      )}

      {timelineOpen && (
        <TimelinePanel
          slide={activeSlide}
          selection={selection}
          onPatchAnimation={patchTimelineAnimationAction}
          onReorder={reorderTimelineAction}
          onDragReorder={reorderTimelineDragAction}
          onBatchApply={applyTimelineAnimationAction}
          onClear={(elementIds) => clearTimelineAnimationsAction(elementIds)}
          onClearAll={() => clearTimelineAnimationsAction()}
          onSelectElement={(elementId) => {
            setSelection([elementId]);
            setEditingId(null);
          }}
          onClose={() => setTimelineOpen(false)}
        />
      )}

      {printing &&
        createPortal(
          <div
            className={`slides-print-root ${printThemeClass(printTheme)}`}
            data-testid="slides-print-view"
            aria-label="打印讲义预览"
            data-print-mode={printMode}
            data-notes-font={printNotesFont}
            data-print-theme={printTheme}
            data-hidden-skipped={hiddenPages ? hiddenPages : undefined}
          >
            {hiddenPages > 0 ? (
              <div className="office-hint slides-print-hidden-hint">已跳过 {hiddenPages} 页隐藏幻灯片（打印 / 讲义 / 备注页只输出可见页）。</div>
            ) : null}
            {printMode === "slides" &&
              printSlides.map((slide, index) => {
                const metrics = printPageMetrics(deck.size, { showNotes: printNotes });
                return (
                  <section className="slides-print-page" key={slide.id} data-print-page={index + 1} data-print-theme={printTheme}>
                    <div className="slides-print-canvas" style={{ width: metrics.width, height: metrics.height }}>
                      <div
                        className="slides-print-scale"
                        style={{ width: deck.size.width, height: deck.size.height, transform: `scale(${metrics.scale})` }}
                      >
                        <SlideSurface
                          slide={slide}
                          theme={deck.theme}
                          width={deck.size.width}
                          height={deck.size.height}
                          pageNumber={pageNumberAt(deck, index)}
                          showPageNumber={printShowPageNumbers}
                        />
                      </div>
                    </div>
                    {printNotes && (
                      <div className={`slides-print-notes ${printNotesFontClass(printNotesFont)}`} data-testid="slides-print-notes-block">
                        <span className="slides-print-notes-label">{PRINT_NOTES_LABEL}</span>
                        <p>{slide.notes.trim() || PRINT_EMPTY_NOTES}</p>
                      </div>
                    )}
                    <div className="slides-print-page-number">
                      {index + 1} / {printSlides.length}
                    </div>
                  </section>
                );
              })}
            {printMode === "handout" &&
              printPlan(printSlides.length, deck.size, {
                mode: "handout",
                perPage: printPerPage,
                includeNotes: printNotes,
                notesFontSize: printNotesFont,
                theme: printTheme,
              }).map((page) => (
                <section
                  className={`slides-print-handout-page slides-print-handout-per-${page.handout?.perPage ?? printPerPage}`}
                  key={page.pageNumber}
                  data-testid="slides-print-handout-page"
                  data-print-page={page.pageNumber}
                  data-per-page={page.handout?.perPage ?? printPerPage}
                  data-print-theme={page.theme}
                >
                  {page.cells.map((cell) => {
                    const slide = printSlides[cell.slideIndex];
                    if (!slide) return null;
                    return (
                      <div className="slides-print-handout-cell" data-testid="slides-print-handout-cell" data-slide-index={cell.slideIndex + 1} key={slide.id}>
                        <div className="slides-print-canvas" style={{ width: cell.width, height: cell.height }}>
                          <div
                            className="slides-print-scale"
                            style={{ width: deck.size.width, height: deck.size.height, transform: `scale(${cell.scale})` }}
                          >
                            <SlideSurface
                              slide={slide}
                              theme={deck.theme}
                              width={deck.size.width}
                              height={deck.size.height}
                              pageNumber={pageNumberAt(deck, cell.slideIndex)}
                              showPageNumber={printShowPageNumbers}
                            />
                          </div>
                        </div>
                        {cell.notes && (
                          <div className={`slides-print-handout-notes ${printNotesFontClass(printNotesFont)}`} data-testid="slides-print-handout-notes">
                            <span className="slides-print-notes-label">{PRINT_NOTES_LABEL}</span>
                            <p>{slide.notes.trim() || PRINT_EMPTY_NOTES}</p>
                          </div>
                        )}
                        <div className="slides-print-page-number">
                          {cell.slideIndex + 1} / {printSlides.length}
                        </div>
                      </div>
                    );
                  })}
                </section>
              ))}
            {printMode === "notes" &&
              printPlan(printSlides.length, deck.size, { mode: "notes", notesFontSize: printNotesFont, theme: printTheme }).map((page) => {
                const cell = page.cells[0];
                const slide = cell ? printSlides[cell.slideIndex] : undefined;
                if (!cell || !slide) return null;
                return (
                  <section
                    className="slides-print-notes-page"
                    key={page.pageNumber}
                    data-testid="slides-print-notes-page"
                    data-print-page={page.pageNumber}
                    data-notes-font={page.notesFontSize}
                    data-print-theme={page.theme}
                  >
                    <div className="slides-print-canvas" style={{ width: cell.width, height: cell.height }}>
                      <div
                        className="slides-print-scale"
                        style={{ width: deck.size.width, height: deck.size.height, transform: `scale(${cell.scale})` }}
                      >
                        <SlideSurface
                          slide={slide}
                          theme={deck.theme}
                          width={deck.size.width}
                          height={deck.size.height}
                          pageNumber={pageNumberAt(deck, cell.slideIndex)}
                          showPageNumber={printShowPageNumbers}
                        />
                      </div>
                    </div>
                    <div className={`slides-print-notes-page-notes ${printNotesFontClass(page.notesFontSize)}`} data-testid="slides-print-notes-page-notes">
                      <span className="slides-print-notes-label">{PRINT_NOTES_LABEL}</span>
                      <p>{slide.notes.trim() || PRINT_EMPTY_NOTES}</p>
                    </div>
                    <div className="slides-print-page-number">
                      {cell.slideIndex + 1} / {printSlides.length}
                    </div>
                  </section>
                );
              })}
          </div>,
          document.body,
        )}

      {presenting && presentDeck && (
        <Presenter
          deck={presentDeck}
          startIndex={presentIndex}
          title={title.trim() || item?.title || "在线演示"}
          presenterMode={presenterInitial}
          audienceWindow={presenterWindow}
          recordControls={<RecordingControls recorder={recorder} variant="hud" />}
          onExit={exitPresentation}
        />
      )}

      {/* Batch 16：快捷键总览弹层（? 打开；Portal 渲染，Esc 关闭并把焦点还给触发按钮）。 */}
      {shortcutsOpen && <ShortcutOverlay onClose={closeShortcuts} />}

      {/* v1.0.5：元素右键上下文菜单 */}
      {elementMenu && (
        <div
          className="slides-context-menu"
          data-testid="slides-element-menu"
          role="menu"
          style={{
            left: Math.min(elementMenu.x, Math.max(8, window.innerWidth - 208)),
            top: Math.min(elementMenu.y, Math.max(8, window.innerHeight - 310)),
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setClipboard(selectedElements.map((el) => JSON.parse(JSON.stringify(el)) as SlideElement));
              setElementMenu(null);
              notify("已复制元素");
            }}
          >
            <span>复制</span>
            <kbd>Ctrl+C</kbd>
          </button>
          {clipboard.length > 0 && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                insertClipboard();
                setElementMenu(null);
              }}
            >
              <span>粘贴</span>
              <kbd>Ctrl+V</kbd>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              duplicateSelection();
              setElementMenu(null);
            }}
          >
            <span>创建副本</span>
            <kbd>Ctrl+D</kbd>
          </button>
          <div className="slides-context-sep" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              changeLayer("front");
              setElementMenu(null);
            }}
          >
            <span>置于顶层</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              changeLayer("back");
              setElementMenu(null);
            }}
          >
            <span>置于底层</span>
          </button>
          {selection.length >= 2 && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                void groupSelection();
                setElementMenu(null);
              }}
            >
              <span>组合所选元素</span>
              <kbd>Ctrl+G</kbd>
            </button>
          )}
          {selectedElements.length === 1 && selectedElements[0]?.type === "group" && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                void ungroupSelection();
                setElementMenu(null);
              }}
            >
              <span>取消组合</span>
              <kbd>Ctrl+Shift+G</kbd>
            </button>
          )}
          <div className="slides-context-sep" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              toggleSelectionLock();
              setElementMenu(null);
            }}
          >
            <span>{selectedElements.every((el) => el.locked === true) ? "解锁元素" : "锁定元素"}</span>
            <kbd>L</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setCommentsOpen(true);
              void loadComments({ silent: true });
              setElementMenu(null);
            }}
          >
            <span>发表元素评论</span>
          </button>
          <div className="slides-context-sep" />
          <button
            type="button"
            role="menuitem"
            className="is-danger"
            onClick={() => {
              deleteSelection();
              setElementMenu(null);
            }}
          >
            <span>删除</span>
            <kbd>Del</kbd>
          </button>
        </div>
      )}

      {/* v1.0.5：缩略图右键上下文菜单 */}
      {thumbMenu && (
        <div
          className="slides-context-menu"
          data-testid="slides-thumb-menu"
          role="menu"
          style={{
            left: Math.min(thumbMenu.x, Math.max(8, window.innerWidth - 208)),
            top: Math.min(thumbMenu.y, Math.max(8, window.innerHeight - 250)),
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setThumbMenu(null);
              void addSlideAction();
            }}
          >
            <span>在下方新建幻灯片</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setThumbMenu(null);
              void duplicateSlideAction();
            }}
          >
            <span>复制此幻灯片</span>
          </button>
          {(() => {
            const targetSlide = deck.slides.find((s) => s.id === thumbMenu.slideId);
            const isHidden = targetSlide?.hidden === true;
            return (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const sid = thumbMenu.slideId;
                  setThumbMenu(null);
                  setSlidesHiddenAction([sid], !isHidden);
                }}
              >
                <span>{isHidden ? "取消隐藏幻灯片" : "隐藏此幻灯片"}</span>
              </button>
            );
          })()}
          <div className="slides-context-sep" />
          <button
            type="button"
            role="menuitem"
            disabled={deck.slides.findIndex((s) => s.id === thumbMenu.slideId) <= 0}
            onClick={() => {
              setThumbMenu(null);
              moveSlide(-1);
            }}
          >
            <span>上移一页</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={deck.slides.findIndex((s) => s.id === thumbMenu.slideId) >= deck.slides.length - 1}
            onClick={() => {
              setThumbMenu(null);
              moveSlide(1);
            }}
          >
            <span>下移一页</span>
          </button>
          <div className="slides-context-sep" />
          <button
            type="button"
            role="menuitem"
            className="is-danger"
            disabled={deck.slides.length <= 1}
            onClick={() => {
              setThumbMenu(null);
              void deleteSlideAction();
            }}
          >
            <span>删除幻灯片</span>
          </button>
        </div>
      )}

      {/* v1.0.5：图片上传 / URL 插入弹窗（替代原生 window.prompt） */}
      {imageModal.open && (
        <div
          className="office-modal-backdrop"
          data-testid="slides-image-modal"
          onClick={() => !imageModal.busy && setImageModal({ open: false, url: "", busy: false })}
        >
          <div className="office-modal" style={{ maxWidth: 440 }} onClick={(event) => event.stopPropagation()}>
            <h3>{imageModal.targetElementId ? "替换图片" : "插入图片"}</h3>
            <p className="office-hint" style={{ margin: "0 0 12px" }}>
              支持上传本地图片（PNG / JPG / WebP / GIF / SVG）、直接拖拽或 Ctrl+V 粘贴截图到画布，也可输入网络图片 URL。
            </p>
            <input
              ref={imageModalFileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
              style={{ display: "none" }}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.currentTarget.value = "";
                if (file) void insertImageFile(file, imageModal.targetElementId);
              }}
            />
            <button
              type="button"
              className="slides-image-dropzone"
              data-testid="slides-image-pick-file"
              disabled={imageModal.busy}
              onClick={() => imageModalFileRef.current?.click()}
            >
              <span style={{ fontSize: 22 }}>🖼️</span>
              <strong>{imageModal.busy ? "正在处理图片…" : "点击选择本地图片上传"}</strong>
              <span className="office-hint">大图将自动优化尺寸以保证 PPTX/HTML 流畅导出</span>
            </button>
            <label className="slides-field" style={{ marginTop: 12 }}>
              <span className="slides-field-label">或输入图片 URL</span>
              <input
                className="office-input"
                data-testid="slides-image-url-input"
                placeholder="https://example.com/image.png"
                value={imageModal.url}
                onChange={(event) => setImageModal((prev) => ({ ...prev, url: event.target.value }))}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void commitImageSrc(imageModal.url, imageModal.targetElementId);
                  }
                }}
              />
            </label>
            <div className="office-modal-actions" style={{ marginTop: 14 }}>
              <button
                type="button"
                className="office-btn ghost"
                disabled={imageModal.busy}
                onClick={() => setImageModal({ open: false, url: "", busy: false })}
              >
                取消
              </button>
              <button
                type="button"
                className="office-btn primary"
                data-testid="slides-image-submit"
                disabled={imageModal.busy || !imageModal.url.trim()}
                onClick={() => void commitImageSrc(imageModal.url, imageModal.targetElementId)}
              >
                {imageModal.targetElementId ? "替换图片" : "插入图片"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

