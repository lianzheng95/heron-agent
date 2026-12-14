/**
 * 画布交互层：选中、拖拽移动、8 方向缩放、旋转、对齐吸附、原位文本编辑。
 *
 * 画布按 deck.size 输出真实尺寸，用 CSS transform 缩放适配容器；所有指针坐标
 * 先除以 scale 换算回画布坐标，再写回元素几何。组合元素整体拖拽/缩放时，会
 * 同步生成子元素的几何补丁（子元素保持绝对坐标）。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { animationCssClass, animationSummary, playbackPlan } from "./animation";
import { canvasElementKeyAction, elementAriaLabel, nextElementFocusId } from "./a11y";
import type { ElementCommentMarker } from "./comments";
import { ElementBody, paragraphsToHtml, readEditedParagraphs, transformGroupChildren } from "./element-view";
import { linkSummary } from "./links";
import { isElementLocked } from "./locking";
import { SNAP_THRESHOLD_PX, computeSnapGuides, type SnapGuide } from "./snap";
import type { DeckTheme, ShapeElement, Slide, SlideElement, TextAlign, TextElement, TextParagraph } from "./types";

const CANVAS_WIDTH = 960;
const CANVAS_HEIGHT = 540;

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
type Handle = (typeof HANDLES)[number];

interface OriginBox {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  /** 组合的子元素快照（绝对坐标），拖拽/缩放时据此同步。 */
  children?: SlideElement[];
}

type Interaction =
  | { mode: "move"; pointerId: number; startX: number; startY: number; origins: Map<string, OriginBox> }
  | { mode: "resize"; pointerId: number; handle: Handle; startX: number; startY: number; origin: OriginBox; elementId: string }
  | { mode: "rotate"; pointerId: number; elementId: string; centerX: number; centerY: number; startAngle: number; startRotation: number }
  | { mode: "marquee"; pointerId: number; startX: number; startY: number; additive: boolean; initialSelection: string[] };

export type CanvasQuickAction =
  | "align-left"
  | "align-center-h"
  | "align-top"
  | "distribute-h"
  | "group"
  | "delete";

export interface CanvasProps {
  slide: Slide;
  theme: DeckTheme;
  /** 画布实际尺寸（deck.size）。 */
  width: number;
  height: number;
  scale: number;
  showGrid: boolean;
  selection: string[];
  editingId: string | null;
  onSelect: (ids: string[]) => void;
  onBeginInteraction: () => void;
  /**
   * 拖拽/缩放过程中的连续更新（不产生撤销快照）。
   * `save: false` 表示只更新本地 deck、不要安排自动保存 —— 拖动结束由
   * `onInteractionEnd` 统一保存一次（Batch 3）。
   */
  onTransientPatches: (
    updates: Array<{ id: string; patch: Record<string, unknown> }>,
    options?: { save?: boolean },
  ) => void;
  /** 一次拖拽 / 缩放 / 旋转结束：调用方在这里只触发一次自动保存。 */
  onInteractionEnd?: () => void;
  onEditText: (elementId: string | null) => void;
  onTextChange: (elementId: string, paragraphs: TextParagraph[]) => void;
  /** v1.0.5：双击形状原位编辑内嵌文本。 */
  onShapeTextChange?: (elementId: string, text: string) => void;
  /** v1.0.5：右键画布元素打开上下文菜单。 */
  onElementContextMenu?: (payload: { clientX: number; clientY: number; elementId: string }) => void;
  /** v1.0.5：多选浮动快捷工具条动作。 */
  onQuickAction?: (action: CanvasQuickAction) => void;
  /** Batch 2：双击表格元素时打开表格编辑器。 */
  onEditTable?: (elementId: string) => void;
  /** 「预览动画」按钮的递增计数；变化时在当前页重播动画。 */
  animationPreviewKey?: number;
  /** 该预览计数针对的页面 id（切换页面后不再重播）。 */
  animationPreviewSlideId?: string;
  /** Batch 6：当前页每个元素上的评论标记（elementId → 数量/是否全部解决）。 */
  commentMarkers?: Record<string, ElementCommentMarker>;
  /**
   * Batch 12：画布页码（传入即显示；由 deck.showSlideNumbers 决定是否传）。
   * `data-testid="slide-number"`，位置与放映 / 打印 / HTML 一致（右下角）。
   */
  pageNumber?: number;
}

interface CanvasPoint {
  x: number;
  y: number;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function SlideCanvas({
  slide,
  theme,
  width,
  height,
  scale,
  showGrid,
  selection,
  editingId,
  onSelect,
  onBeginInteraction,
  onTransientPatches,
  onInteractionEnd,
  onEditText,
  onTextChange,
  onShapeTextChange,
  onElementContextMenu,
  onQuickAction,
  onEditTable,
  animationPreviewKey = 0,
  animationPreviewSlideId,
  commentMarkers,
  pageNumber,
}: CanvasProps) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const interactionRef = useRef<Interaction | null>(null);
  /** 本次拖拽/缩放/旋转是否真的改动了元素（决定结束时要否触发一次保存）。 */
  const interactionChangedRef = useRef(false);
  /** 当前显示的对齐参考线（拖动/缩放过程中更新；结束时清空）。 */
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  /** 框选矩形（画布坐标）。 */
  const [marqueeRect, setMarqueeRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const editElementRef = useRef<TextElement | null>(null);

  // 编辑器「预览动画」：仅针对触发预览的那一页，用 CSS 时间轴整体重播。
  const previewPlan = useMemo(
    () => (animationPreviewKey > 0 && animationPreviewSlideId === slide.id ? playbackPlan(slide) : null),
    [animationPreviewKey, animationPreviewSlideId, slide],
  );
  const previewSteps = useMemo(() => {
    const map = new Map<string, { startMs: number; durationMs: number }>();
    for (const step of previewPlan?.steps ?? []) map.set(step.elementId, { startMs: step.startMs, durationMs: step.durationMs });
    return map;
  }, [previewPlan]);

  const selectedId = selection.length === 1 ? selection[0] : null;
  const selectedElement = useMemo(
    () => (selectedId ? slide.elements.find((element) => element.id === selectedId) ?? null : null),
    [selectedId, slide.elements],
  );
  const selectedLocked = selectedElement ? isElementLocked(selectedElement) : false;
  const editingElement = useMemo(
    () => (editingId ? slide.elements.find((element) => element.id === editingId && element.type === "text") ?? null : null),
    [editingId, slide.elements],
  ) as TextElement | null;
  const editingShapeElement = useMemo(
    () =>
      editingId
        ? (slide.elements.find(
            (element) => element.id === editingId && element.type === "shape" && element.shape !== "line",
          ) as ShapeElement | undefined) ?? null
        : null,
    [editingId, slide.elements],
  );
  const multiBounds = useMemo(() => {
    if (selection.length < 2) return null;
    const picked = slide.elements.filter((element) => selection.includes(element.id));
    if (picked.length < 2) return null;
    const minX = Math.min(...picked.map((element) => element.x));
    const minY = Math.min(...picked.map((element) => element.y));
    const maxX = Math.max(...picked.map((element) => element.x + element.w));
    const maxY = Math.max(...picked.map((element) => element.y + element.h));
    return { x: minX, y: minY, w: Math.max(16, maxX - minX), h: Math.max(16, maxY - minY), count: picked.length };
  }, [selection, slide.elements]);

  // 进入编辑时只生成一次初始 HTML：编辑期间由浏览器持有 DOM，React 不再覆盖。
  const editHtml = useMemo(
    () => (editingElement ? paragraphsToHtml(editingElement.paragraphs, theme) : ""),
    [editingElement?.id, theme],
  );
  useEffect(() => {
    editElementRef.current = editingElement;
  }, [editingElement]);

  useEffect(() => {
    if (!editingElement) return;
    const node = document.querySelector<HTMLElement>(`[data-edit-element="${editingElement.id}"]`);
    if (node) {
      node.focus();
      const range = document.createRange();
      range.selectNodeContents(node);
      range.collapse(false);
      const selectionRange = window.getSelection();
      selectionRange?.removeAllRanges();
      selectionRange?.addRange(range);
    }
  }, [editingElement?.id]);

  useEffect(() => {
    if (!editingShapeElement) return;
    const node = document.querySelector<HTMLTextAreaElement>('[data-testid="slide-edit-shape-text"]');
    if (node) {
      node.focus();
      const len = node.value.length;
      node.setSelectionRange(len, len);
    }
  }, [editingShapeElement?.id]);

  const pointOf = (clientX: number, clientY: number): CanvasPoint => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale };
  };

  /** 其它元素的矩形（排除正在移动的元素），传给纯函数吸附模块。 */
  const snapTargetsOf = (excluded: Set<string>): Array<{ x: number; y: number; w: number; h: number; id: string }> =>
    slide.elements
      .filter((element) => !excluded.has(element.id))
      .map((element) => ({ x: element.x, y: element.y, w: element.w, h: element.h, id: element.id }));

  /** 拖动/缩放只作用于未锁定元素（Batch 13：锁定元素选中后不可移动）。 */
  const selectedOrigins = (ids: string[]): Map<string, OriginBox> => {
    const map = new Map<string, OriginBox>();
    for (const id of ids) {
      const element = slide.elements.find((item) => item.id === id);
      if (element && !isElementLocked(element)) {
        map.set(id, {
          x: element.x,
          y: element.y,
          w: element.w,
          h: element.h,
          rotation: element.rotation,
          ...(element.type === "group" ? { children: cloneJson(element.children) } : {}),
        });
      }
    }
    return map;
  };

  const startElementPointer = (event: ReactPointerEvent<HTMLDivElement>, element: SlideElement): void => {
    if (event.button !== 0) return;
    if (editingId === element.id) return;
    event.preventDefault();
    event.stopPropagation();
    const isSelected = selection.includes(element.id);
    let nextSelection: string[];
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      nextSelection = isSelected ? selection.filter((id) => id !== element.id) : [...selection, element.id];
      if (!nextSelection.length) nextSelection = [element.id];
    } else if (isSelected) {
      nextSelection = selection;
    } else {
      nextSelection = [element.id];
    }
    onSelect(nextSelection);
    onEditText(null);
    // Batch 13：锁定元素仍可选中（属性面板才能解锁），但不进入拖动 / 缩放 / 旋转交互。
    const movable = nextSelection.filter((id) => !isElementLocked(slide.elements.find((item) => item.id === id)));
    if (!movable.length) return;
    onBeginInteraction();
    interactionChangedRef.current = false;
    const point = pointOf(event.clientX, event.clientY);
    interactionRef.current = {
      mode: "move",
      pointerId: event.pointerId,
      startX: point.x,
      startY: point.y,
      origins: selectedOrigins(movable),
    };
  };

  const startResize = (event: ReactPointerEvent<HTMLDivElement>, handle: Handle, element: SlideElement): void => {
    if (event.button !== 0) return;
    if (isElementLocked(element)) return;
    event.preventDefault();
    event.stopPropagation();
    onBeginInteraction();
    interactionChangedRef.current = false;
    const point = pointOf(event.clientX, event.clientY);
    const origin = { x: element.x, y: element.y, w: element.w, h: element.h, rotation: element.rotation };
    interactionRef.current = { mode: "resize", pointerId: event.pointerId, handle, startX: point.x, startY: point.y, origin, elementId: element.id };
    canvasRef.current?.setPointerCapture(event.pointerId);
  };

  const startRotate = (event: ReactPointerEvent<HTMLDivElement>, element: SlideElement): void => {
    if (event.button !== 0) return;
    if (isElementLocked(element)) return;
    event.preventDefault();
    event.stopPropagation();
    onBeginInteraction();
    interactionChangedRef.current = false;
    const point = pointOf(event.clientX, event.clientY);
    const centerX = element.x + element.w / 2;
    const centerY = element.y + element.h / 2;
    const startAngle = (Math.atan2(point.y - centerY, point.x - centerX) * 180) / Math.PI;
    interactionRef.current = {
      mode: "rotate",
      pointerId: event.pointerId,
      elementId: element.id,
      centerX,
      centerY,
      startAngle,
      startRotation: element.rotation,
    };
    canvasRef.current?.setPointerCapture(event.pointerId);
  };

  const handleMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const interaction = interactionRef.current;
    if (!interaction || interaction.pointerId !== event.pointerId) return;
    const point = pointOf(event.clientX, event.clientY);
    if (interaction.mode === "marquee") {
      const rx = Math.min(interaction.startX, point.x);
      const ry = Math.min(interaction.startY, point.y);
      const rw = Math.abs(point.x - interaction.startX);
      const rh = Math.abs(point.y - interaction.startY);
      if (rw < 3 && rh < 3) {
        setMarqueeRect(null);
        return;
      }
      setMarqueeRect({ x: rx, y: ry, w: rw, h: rh });
      const hits = slide.elements
        .filter((element) => element.x < rx + rw && element.x + element.w > rx && element.y < ry + rh && element.y + element.h > ry)
        .map((element) => element.id);
      const merged = interaction.additive ? Array.from(new Set([...interaction.initialSelection, ...hits])) : hits;
      onSelect(merged);
      return;
    }
    if (interaction.mode === "move") {
      let dx = point.x - interaction.startX;
      let dy = point.y - interaction.startY;
      if (Math.hypot(dx, dy) < 2 && !interactionChangedRef.current) return;
      try {
        if (!canvasRef.current?.hasPointerCapture(event.pointerId)) {
          canvasRef.current?.setPointerCapture(event.pointerId);
        }
      } catch {
        // synthetic pointer events may not support capture
      }
      let bounds = { x: Infinity, y: Infinity, w: 0, h: 0 };
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const origin of interaction.origins.values()) {
        minX = Math.min(minX, origin.x);
        minY = Math.min(minY, origin.y);
        maxX = Math.max(maxX, origin.x + origin.w);
        maxY = Math.max(maxY, origin.y + origin.h);
      }
      if (Number.isFinite(minX)) bounds = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
      // 纯函数吸附：画布中心/边缘（蓝）+ 其它元素边缘/中心（红），阈值 6px。
      const snap = computeSnapGuides(
        { x: bounds.x + dx, y: bounds.y + dy, w: bounds.w, h: bounds.h },
        snapTargetsOf(new Set(interaction.origins.keys())),
        { width, height },
        SNAP_THRESHOLD_PX,
      );
      dx += snap.dx;
      dy += snap.dy;
      setGuides(snap.guides);
      const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];
      for (const [id, origin] of interaction.origins) {
        const nextX = round(clamp(origin.x + dx, 0, width));
        const nextY = round(clamp(origin.y + dy, 0, height));
        const patch: Record<string, unknown> = { x: nextX, y: nextY };
        if (origin.children) {
          patch.children = transformGroupChildren(origin.children, origin, { x: nextX, y: nextY, w: origin.w, h: origin.h });
        }
        updates.push({ id, patch });
      }
      interactionChangedRef.current = true;
      onTransientPatches(updates, { save: false });
      return;
    }
    if (interaction.mode === "resize") {
      const dx = point.x - interaction.startX;
      const dy = point.y - interaction.startY;
      const { origin, handle } = interaction;
      const rad = (origin.rotation * Math.PI) / 180;
      // 把画布坐标的位移转回元素本地坐标，旋转后的手柄也能正确地改变宽高。
      const localDx = dx * Math.cos(rad) + dy * Math.sin(rad);
      const localDy = -dx * Math.sin(rad) + dy * Math.cos(rad);
      const west = handle.includes("w");
      const east = handle.includes("e");
      const north = handle.includes("n");
      const south = handle.includes("s");
      let w = origin.w + (east ? localDx : west ? -localDx : 0);
      let h = origin.h + (south ? localDy : north ? -localDy : 0);
      if (event.shiftKey && (west || east) && (north || south) && origin.h > 0) {
        const ratio = origin.w / origin.h;
        if (Math.abs(localDx) >= Math.abs(localDy)) {
          w = clamp(w, 24, width * 2);
          h = w / Math.max(0.05, ratio);
        } else {
          h = clamp(h, 24, height * 2);
          w = h * Math.max(0.05, ratio);
        }
      }
      w = clamp(w, 24, width * 2);
      h = clamp(h, 24, height * 2);
      let x = origin.x;
      let y = origin.y;
      if (origin.rotation === 0) {
        x = west ? origin.x + (origin.w - w) : origin.x;
        y = north ? origin.y + (origin.h - h) : origin.y;
      }
      // 缩放也走同一套吸附：仅未旋转的元素按手柄方向吸收吸附位移。
      if (origin.rotation === 0) {
        const snap = computeSnapGuides({ x, y, w, h }, snapTargetsOf(new Set([interaction.elementId])), { width, height }, SNAP_THRESHOLD_PX);
        setGuides(snap.guides);
        if (snap.dx) {
          if (west) {
            x += snap.dx;
            w -= snap.dx;
          } else if (east) {
            w += snap.dx;
          }
        }
        if (snap.dy) {
          if (north) {
            y += snap.dy;
            h -= snap.dy;
          } else if (south) {
            h += snap.dy;
          }
        }
        w = clamp(w, 24, width * 2);
        h = clamp(h, 24, height * 2);
      } else {
        setGuides([]);
      }
      x = round(clamp(x, 0, width));
      y = round(clamp(y, 0, height));
      const patch: Record<string, unknown> = { x, y, w: round(w), h: round(h) };
      if (origin.children) {
        patch.children = transformGroupChildren(origin.children, origin, { x, y, w: round(w), h: round(h) });
      }
      interactionChangedRef.current = true;
      onTransientPatches([{ id: interaction.elementId, patch }], { save: false });
      return;
    }
    // rotate
    const angle = (Math.atan2(point.y - interaction.centerY, point.x - interaction.centerX) * 180) / Math.PI;
    let rotation = interaction.startRotation + (angle - interaction.startAngle);
    if (event.shiftKey) rotation = Math.round(rotation / 15) * 15;
    const normalized = round(((rotation % 360) + 360) % 360);
    interactionChangedRef.current = true;
    onTransientPatches([{ id: interaction.elementId, patch: { rotation: normalized } }], { save: false });
  };

  const endInteraction = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!interactionRef.current) return;
    if (interactionRef.current.pointerId !== event.pointerId) return;
    const finished = interactionRef.current;
    interactionRef.current = null;
    setGuides([]);
    if (finished.mode === "marquee") {
      const point = pointOf(event.clientX, event.clientY);
      if (Math.abs(point.x - finished.startX) < 3 && Math.abs(point.y - finished.startY) < 3 && !finished.additive) {
        onSelect([]);
      }
      setMarqueeRect(null);
    }
    try {
      canvasRef.current?.releasePointerCapture(event.pointerId);
    } catch {
      // pointer capture may already be released
    }
    // 拖动/缩放/旋转结束：只有真的改动过元素时才触发一次自动保存
    // （单击选中不保存；过程中只更新本地视图，save:false）。
    if (interactionChangedRef.current) {
      interactionChangedRef.current = false;
      onInteractionEnd?.();
    }
  };

  const onBackgroundPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget || event.button !== 0) return;
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    if (!additive) onSelect([]);
    onEditText(null);
    const point = pointOf(event.clientX, event.clientY);
    interactionRef.current = {
      mode: "marquee",
      pointerId: event.pointerId,
      startX: point.x,
      startY: point.y,
      additive,
      initialSelection: additive ? [...selection] : [],
    };
    setMarqueeRect(null);
    canvasRef.current?.setPointerCapture(event.pointerId);
  };

  const syncEditingDom = (): void => {
    const element = editElementRef.current;
    if (!element) return;
    const node = document.querySelector<HTMLElement>(`[data-edit-element="${element.id}"]`);
    if (!node) return;
    const paragraphs = readEditedParagraphs(node, element.paragraphs);
    onTextChange(element.id, paragraphs);
  };

  const runInlineExecCommand = (command: string, value?: string): void => {
    const element = editElementRef.current;
    if (!element) return;
    const node = document.querySelector<HTMLElement>(`[data-edit-element="${element.id}"]`);
    node?.focus({ preventScroll: true });
    try {
      document.execCommand(command, false, value);
    } catch {
      // ignore unsupported execCommand in synthetic environments
    }
    syncEditingDom();
  };

  const applyInlineAlign = (align: TextAlign): void => {
    const element = editElementRef.current;
    if (!element) return;
    const node = document.querySelector<HTMLElement>(`[data-edit-element="${element.id}"]`);
    const current = node ? readEditedParagraphs(node, element.paragraphs) : element.paragraphs;
    const next = current.map((paragraph) => ({ ...paragraph, align }));
    onTextChange(element.id, next);
    if (node) {
      for (const p of Array.from(node.querySelectorAll<HTMLElement>("[data-slide-paragraph]"))) {
        p.style.textAlign = align;
      }
    }
  };

  const updateEditingText = (event: React.FormEvent<HTMLDivElement>): void => {
    const element = editElementRef.current;
    if (!element) return;
    const paragraphs = readEditedParagraphs(event.currentTarget, element.paragraphs);
    onTextChange(element.id, paragraphs);
  };

  // ------------------------------------------------- 元素键盘可用性（Batch 16）
  /** 找到画布上某个元素对应的可聚焦 DOM 节点（Tab 循环时移动焦点用）。 */
  const elementNodeOf = (elementId: string): HTMLElement | null => {
    const nodes = canvasRef.current?.querySelectorAll<HTMLElement>(".slide-element");
    if (!nodes) return null;
    for (const node of Array.from(nodes)) {
      if (node.dataset.elementId === elementId) return node;
    }
    return null;
  };

  /**
   * 元素键盘交互：
   * - Tab / Shift+Tab：按 z 轴顺序在元素之间循环（选中并聚焦下一个元素）；
   * - Enter / 空格：选中当前聚焦元素；
   * - Esc：退出元素循环（清空选择，焦点回到画布容器）。
   * 文本编辑（contentEditable）/ 表格编辑器里的按键保持原生行为。
   */
  const onElementKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>, element: SlideElement): void => {
    const target = event.target as HTMLElement | null;
    if (
      editingId === element.id ||
      (target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable))
    ) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onSelect([]);
      onEditText(null);
      canvasRef.current?.focus({ preventScroll: true });
      return;
    }
    const action = canvasElementKeyAction(event);
    if (action === "next-element" || action === "previous-element") {
      event.preventDefault();
      const nextId = nextElementFocusId(slide.elements, element.id, action === "previous-element");
      if (!nextId) return;
      onSelect([nextId]);
      onEditText(null);
      elementNodeOf(nextId)?.focus({ preventScroll: true });
      return;
    }
    if (action === "activate") {
      event.preventDefault();
      onSelect([element.id]);
    }
  };

  return (
    <div className="slides-canvas-frame" style={{ width: width * scale, height: height * scale }}>
      <div
        ref={canvasRef}
        className={`slides-canvas ${showGrid ? "show-grid" : ""}`}
        data-testid="slide-canvas"
        aria-label="幻灯片画布"
        tabIndex={-1}
        style={{
          width,
          height,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
          ...backgroundStyleOf(slide, theme),
          fontFamily: theme.fontFamily,
          color: theme.textColor,
        }}
        onPointerDown={onBackgroundPointerDown}
        onPointerMove={handleMove}
        onPointerUp={endInteraction}
        onPointerCancel={endInteraction}
      >
        {[...slide.elements]
          .sort((a, b) => a.z - b.z)
          .map((element) => {
            const selected = selection.includes(element.id);
            const editing = editingId === element.id;
            const previewStep = previewSteps.get(element.id);
            return (
              <div
                key={element.id}
                className={`slide-element ${selected ? "is-selected" : ""} ${editing ? "is-editing" : ""} ${isElementLocked(element) ? "is-locked" : ""}`}
                data-testid="slide-element"
                data-element-id={element.id}
                data-element-type={element.type}
                data-animation={element.animation?.type}
                data-locked={isElementLocked(element) ? "1" : "0"}
                role="button"
                tabIndex={0}
                aria-label={elementAriaLabel(element)}
                aria-pressed={selected}
                onFocus={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (!selection.includes(element.id)) onSelect([element.id]);
                }}
                onKeyDown={(event) => onElementKeyDown(event, element)}
                style={{
                  position: "absolute",
                  left: element.x,
                  top: element.y,
                  width: element.w,
                  height: element.h,
                  transform: element.rotation ? `rotate(${element.rotation}deg)` : undefined,
                  zIndex: element.z + 10,
                }}
                onPointerDown={(event) => startElementPointer(event, element)}
                onContextMenu={(event: ReactMouseEvent<HTMLDivElement>) => {
                  if (!onElementContextMenu) return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (!selection.includes(element.id)) onSelect([element.id]);
                  onEditText(null);
                  onElementContextMenu({
                    clientX: event.clientX,
                    clientY: event.clientY,
                    elementId: element.id,
                  });
                }}
                onDoubleClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (isElementLocked(element)) {
                    // Batch 13：锁定元素双击只选中，不进入文本 / 表格编辑。
                    onSelect([element.id]);
                    return;
                  }
                  if (element.type === "text") {
                    onSelect([element.id]);
                    onEditText(element.id);
                  } else if (element.type === "shape" && element.shape !== "line" && onShapeTextChange) {
                    onSelect([element.id]);
                    onEditText(element.id);
                  } else if (element.type === "table") {
                    // Batch 2：双击表格打开单元格编辑器（Tab / Enter 编辑）。
                    onSelect([element.id]);
                    onEditTable?.(element.id);
                  }
                }}
              >
                {editing && editingShapeElement ? (
                  <div className="slide-edit-shape-wrap" style={{ position: "relative", width: "100%", height: "100%" }}>
                    <ElementBody element={{ ...editingShapeElement, text: undefined }} theme={theme} />
                    <textarea
                      autoFocus
                      data-testid="slide-edit-shape-text"
                      aria-label="编辑形状内文字"
                      className="slide-edit-shape-textarea"
                      value={editingShapeElement.text ?? ""}
                      placeholder="输入形状文字…"
                      style={{
                        color: editingShapeElement.textColor ?? (editingShapeElement.fill ? "#ffffff" : theme.textColor),
                        fontSize: editingShapeElement.fontSize ?? 18,
                        fontWeight: editingShapeElement.bold ? 700 : 400,
                        fontStyle: editingShapeElement.italic ? "italic" : "normal",
                        textAlign: editingShapeElement.align ?? "center",
                      }}
                      onChange={(event) => onShapeTextChange?.(editingShapeElement.id, event.target.value)}
                      onBlur={() => onEditText(null)}
                      onPointerDown={(event) => event.stopPropagation()}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          event.stopPropagation();
                          onEditText(null);
                        }
                      }}
                    />
                  </div>
                ) : editing && editingElement ? (
                  <div
                    className="slide-edit-text"
                    style={{
                      width: "100%",
                      height: "100%",
                      padding: editingElement.style?.padding ?? 0,
                      boxSizing: "border-box",
                      background: editingElement.style?.fill,
                      display: "flex",
                      flexDirection: "column",
                      justifyContent:
                        editingElement.style?.valign === "middle"
                          ? "center"
                          : editingElement.style?.valign === "bottom"
                            ? "flex-end"
                            : "flex-start",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      key={editingElement.id}
                      data-edit-element={editingElement.id}
                      contentEditable
                      suppressContentEditableWarning
                      spellCheck={false}
                      className="slide-edit-text-inner"
                      style={{ outline: "none", width: "100%", height: "100%", overflow: "auto" }}
                      dangerouslySetInnerHTML={{ __html: editHtml }}
                      onInput={updateEditingText}
                      onBlur={() => onEditText(null)}
                      onPointerDown={(event) => event.stopPropagation()}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          event.stopPropagation();
                          onEditText(null);
                          return;
                        }
                        if ((event.ctrlKey || event.metaKey) && !event.altKey) {
                          const lower = event.key.toLowerCase();
                          if (lower === "b" || lower === "i" || lower === "u") {
                            event.preventDefault();
                            event.stopPropagation();
                            runInlineExecCommand(lower === "b" ? "bold" : lower === "i" ? "italic" : "underline");
                          }
                        }
                      }}
                    />
                  </div>
                ) : previewStep && element.animation ? (
                  <div
                    key={`${element.id}-preview-${animationPreviewKey}`}
                    className={animationCssClass(element.animation)}
                    data-animation-preview="1"
                    style={{
                      width: "100%",
                      height: "100%",
                      animationDuration: `${previewStep.durationMs}ms`,
                      animationDelay: `${previewStep.startMs}ms`,
                    }}
                  >
                    <ElementBody element={element} theme={theme} />
                  </div>
                ) : (
                  <ElementBody element={element} theme={theme} />
                )}
                {element.animation && !editing && (
                  <span
                    className="slide-animation-badge"
                    data-testid="slide-animation-badge"
                    title={`入场动画：${animationSummary(element.animation)}`}
                  >
                    ⚡{element.animation.order + 1}
                  </span>
                )}
                {/* Batch 10：元素超链接角标（点击目标摘要；放映时点击元素跳转）。 */}
                {element.link && !editing && (
                  <span className="slide-link-badge" data-testid="slide-link-badge" title={linkSummary(element.link)}>
                    🔗
                  </span>
                )}
                {/* Batch 13：锁定角标（锁定仅编辑保护；放映/导出不显示角标）。 */}
                {isElementLocked(element) && !editing && (
                  <span
                    className="slide-lock-badge"
                    data-testid="slide-lock-badge"
                    data-element-id={element.id}
                    title="元素已锁定：画布不可拖动 / 缩放 / 旋转 / 双击编辑，也不能删除（按 L 解锁）"
                  >
                    🔒
                  </span>
                )}
                {/* Batch 6：元素评论标记；线程全部解决后变灰。 */}
                {commentMarkers?.[element.id] && !editing && (
                  <span
                    className={`slide-comment-marker ${commentMarkers[element.id].resolved ? "resolved" : ""}`}
                    data-testid="slide-comment-marker"
                    data-element-id={element.id}
                    data-resolved={commentMarkers[element.id].resolved ? "1" : "0"}
                    title={
                      commentMarkers[element.id].resolved
                        ? `该元素上的 ${commentMarkers[element.id].count} 条评论已全部解决`
                        : `该元素有 ${commentMarkers[element.id].count} 条未解决评论`
                    }
                  >
                    💬{commentMarkers[element.id].count}
                  </span>
                )}
              </div>
            );
          })}

        {/* 对齐参考线：蓝色 = 画布边缘/中心，红色 = 其它元素（Batch 3） */}
        <div className="slides-guides" data-testid="slide-guides" aria-hidden>
          {guides.map((guide, index) => (
            <div
              key={`${guide.orientation}-${guide.position}-${guide.elementId ?? "canvas"}-${index}`}
              className={`slide-guide ${guide.orientation === "vertical" ? "slide-guide-v" : "slide-guide-h"} slide-guide-${guide.color}`}
              data-orientation={guide.orientation}
              data-color={guide.color}
              data-kind={guide.kind}
              data-element-id={guide.elementId}
              style={guide.orientation === "vertical" ? { left: guide.position } : { top: guide.position }}
            />
          ))}
        </div>

        {/* 单元素选中框、缩放手柄与旋转手柄；Batch 13：锁定元素只显示选中框（无手柄）。 */}
        {editingElement && (
          <div
            className="slide-inline-format-bar"
            data-testid="slide-inline-format-bar"
            role="toolbar"
            aria-label="原位文本格式栏"
            style={{
              position: "absolute",
              left: clamp(editingElement.x, 8, Math.max(8, width - 270)),
              top: editingElement.y >= 46 ? editingElement.y - 42 : editingElement.y + editingElement.h + 8,
              zIndex: 10050,
            }}
            onMouseDown={(event) => event.preventDefault()}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <button type="button" title="加粗（Ctrl+B）" onClick={() => runInlineExecCommand("bold")}>
              <strong>B</strong>
            </button>
            <button type="button" title="斜体（Ctrl+I）" onClick={() => runInlineExecCommand("italic")}>
              <em>I</em>
            </button>
            <button type="button" title="下划线（Ctrl+U）" onClick={() => runInlineExecCommand("underline")}>
              <u>U</u>
            </button>
            <button type="button" title="删除线" onClick={() => runInlineExecCommand("strikeThrough")}>
              <s>S</s>
            </button>
            <span className="slide-inline-bar-sep" aria-hidden />
            <button type="button" title="左对齐" onClick={() => applyInlineAlign("left")}>
              ⬅
            </button>
            <button type="button" title="居中对齐" onClick={() => applyInlineAlign("center")}>
              ⬌
            </button>
            <button type="button" title="右对齐" onClick={() => applyInlineAlign("right")}>
              ➡
            </button>
            <span className="slide-inline-bar-sep" aria-hidden />
            {["#0f172a", "#2563eb", "#dc2626", "#16a34a", "#d97706"].map((swatch) => (
              <button
                key={swatch}
                type="button"
                className="slide-inline-color-dot"
                title={`文字颜色 ${swatch}`}
                style={{ background: swatch }}
                onClick={() => runInlineExecCommand("foreColor", swatch)}
              />
            ))}
          </div>
        )}

        {multiBounds && !editingId && (
          <div
            className="slide-multi-selection"
            data-testid="slide-multi-selection"
            style={{
              position: "absolute",
              left: multiBounds.x,
              top: multiBounds.y,
              width: multiBounds.w,
              height: multiBounds.h,
              zIndex: 10030,
              pointerEvents: "none",
            }}
          >
            {onQuickAction && (
              <div
                className="slide-multi-quick-bar"
                data-testid="slide-multi-quick-bar"
                role="toolbar"
                aria-label="多选快捷操作"
                style={{
                  top: multiBounds.y >= 44 ? -40 : multiBounds.h + 8,
                  pointerEvents: "auto",
                }}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <button type="button" title="左对齐" onClick={() => onQuickAction("align-left")}>
                  ⇤ 左对齐
                </button>
                <button type="button" title="水平居中" onClick={() => onQuickAction("align-center-h")}>
                  ↔ 居中
                </button>
                <button type="button" title="顶对齐" onClick={() => onQuickAction("align-top")}>
                  ⤒ 顶对齐
                </button>
                {multiBounds.count >= 3 && (
                  <button type="button" title="水平等距分布" onClick={() => onQuickAction("distribute-h")}>
                    ⇹ 等距
                  </button>
                )}
                <button type="button" title="组合（Ctrl+G）" onClick={() => onQuickAction("group")}>
                  ⧉ 组合
                </button>
                <button type="button" className="is-danger" title="删除所选" onClick={() => onQuickAction("delete")}>
                  删除
                </button>
              </div>
            )}
          </div>
        )}

        {marqueeRect && (
          <div
            className="slide-marquee"
            data-testid="slide-marquee"
            aria-hidden
            style={{
              position: "absolute",
              left: marqueeRect.x,
              top: marqueeRect.y,
              width: marqueeRect.w,
              height: marqueeRect.h,
              zIndex: 10040,
              pointerEvents: "none",
            }}
          />
        )}

        {selectedElement && !editingId && (
          <div
            className={`slide-selection ${selectedLocked ? "is-locked" : ""}`}
            data-locked={selectedLocked ? "1" : "0"}
            style={{
              position: "absolute",
              left: selectedElement.x,
              top: selectedElement.y,
              width: selectedElement.w,
              height: selectedElement.h,
              transform: selectedElement.rotation ? `rotate(${selectedElement.rotation}deg)` : undefined,
              zIndex: selectedElement.z + 200,
            }}
          >
            {selectedLocked ? (
              <span className="slide-selection-lock-hint" data-testid="slide-lock-selection-hint" title="按 L 或属性面板解锁">
                🔒 已锁定（按 L 解锁）
              </span>
            ) : (
              <>
                {HANDLES.map((handle) => (
                  <div
                    key={handle}
                    className={`slide-handle handle-${handle}`}
                    data-handle={handle}
                    aria-label={`缩放手柄 ${handle}`}
                    onPointerDown={(event) => startResize(event, handle, selectedElement)}
                  />
                ))}
                <div className="slide-rotate-stem" aria-hidden />
                <div
                  className="slide-rotate-handle"
                  title="拖动旋转（按住 Shift 以 15° 吸附）"
                  aria-label="旋转手柄"
                  onPointerDown={(event) => startRotate(event, selectedElement)}
                />
              </>
            )}
          </div>
        )}

        {slide.elements.length === 0 && !editingId && (
          <div className="slide-empty-hint">从工具栏插入文本、形状、图片、表格或图表</div>
        )}

        {/* Batch 12：画布页码（deck.showSlideNumbers 开启时由编辑器传入；缩略图不受影响）。 */}
        {pageNumber !== undefined && (
          <div className="slide-number" data-testid="slide-number" data-page-number={pageNumber} aria-label={`第 ${pageNumber} 页`}>
            {pageNumber}
          </div>
        )}
      </div>
    </div>
  );
}

export { CANVAS_WIDTH, CANVAS_HEIGHT };

function backgroundStyleOf(slide: Slide, theme: DeckTheme): { background: string } {
  const background = slide.background;
  if (background?.type === "color" || background?.type === "gradient") return { background: background.value };
  if (background?.type === "image") return { background: `#111 center / cover no-repeat url(${JSON.stringify(background.value)})` };
  return { background: theme.background };
}
