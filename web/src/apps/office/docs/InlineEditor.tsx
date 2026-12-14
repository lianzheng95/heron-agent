/**
 * 行内富文本编辑器。
 *
 * 每个块拥有自己的 contentEditable 区域；DOM 只是「渲染 + 输入法」的表面，
 * 真正的状态是 DocBlock.spans。每次输入后立刻把 DOM 序列化回 spans，格式
 * 按钮通过 DOM Range 包裹 / 解包后再次序列化 —— 模型始终是唯一真相，不存在
 * 依赖浏览器 execCommand 撤销栈的问题。
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { ClipboardEvent, CSSProperties, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import { readSpansFromDom, spansToHtml, type FootnoteNumbering } from "./model";
import type { Footnote, InlineSpan, Mention, Reminder } from "./types";

export type InlineFormat =
  | { kind: "bold" | "italic" | "underline" | "strike" | "code" | "highlight" }
  | { kind: "color"; value: string }
  | { kind: "bg"; value: string }
  | { kind: "fontSize"; value: number | null }
  | { kind: "link"; value: string }
  | { kind: "clear" };

/** 输入 `/` 时上报给编辑器的触发信息（支持行首及句中空白/中文标点后触发，对标飞书斜杠菜单）。 */
export interface SlashTrigger {
  query: string;
  start: number;
  end: number;
  x: number;
  y: number;
}

/** 行内特殊元素（公式 / 提及 / 脚注 / 提醒）点击：由编辑器打开弹层、跳转或切换状态。 */
export type InlineSpecial =
  | { kind: "equation"; latex: string }
  | { kind: "mention"; mention: Mention }
  | { kind: "footnote"; footnote: Footnote }
  | { kind: "reminder"; reminder: Reminder; withModifier?: boolean };

/** 输入 `@` 时上报给编辑器的触发信息（偏移是模型字符偏移）。 */
export interface MentionTrigger {
  query: string;
  start: number;
  end: number;
  x: number;
  y: number;
}

export interface InlineEditorHandle {
  format: (mark: InlineFormat) => void;
  /** Replace the DOM text with the given spans even while focused (programmatic edits such as markdown shortcuts). */
  forceSync: (spans: InlineSpan[]) => void;
  getOffsets: () => { start: number; end: number };
  focusAt: (position: "start" | "end" | number) => void;
  select: (start: number, end: number) => void;
  serialize: () => InlineSpan[];
  rect: () => DOMRect | undefined;
}

export interface FocusRequest {
  blockId: string;
  position: "start" | "end" | number;
  nonce: number;
}

interface InlineEditorProps {
  blockId: string;
  spans: InlineSpan[];
  /** 只读（文档锁定时）：禁用输入/粘贴，但保留点击公式/提及的交互。 */
  readOnly?: boolean;
  placeholder?: string;
  className?: string;
  style?: CSSProperties;
  /** 文档级脚注编号表（Batch 5）：正文上标与文末脚注区编号一致。 */
  footnoteNumbers?: FootnoteNumbering;
  register: (blockId: string, handle: InlineEditorHandle | null) => void;
  onChange: (spans: InlineSpan[]) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>, offsets: { start: number; end: number }) => boolean;
  onFocus?: (blockId: string) => void;
  onBlur?: () => void;
  onPasteText?: (text: string, offsets: { start: number; end: number }) => boolean;
  onPasteImage?: (file: File) => void;
  onLinkShortcut?: () => void;
  onSlash?: (blockId: string, trigger: SlashTrigger | null) => void;
  /** 点击行内公式 / 提及（打开编辑弹层或跳转文档）。 */
  onSpecialClick?: (special: InlineSpecial) => void;
  /** 输入 `@` 时上报提及触发；没有 @ 时上报 null（关闭菜单）。 */
  onMention?: (trigger: MentionTrigger | null) => void;
  focusRequest?: FocusRequest;
  syncKey?: number;
}

/** 行内特殊元素的模型文本长度：公式按 LaTeX 长度、提及/脚注/提醒为 0。 */
function specialModelLength(element: Element): number | undefined {
  const equation = element.getAttribute("data-equation");
  if (equation !== null) return equation.length;
  if (element.getAttribute("data-mention") !== null) return 0;
  if (element.getAttribute("data-footnote") !== null) return 0;
  if (element.getAttribute("data-reminder") !== null) return 0;
  return undefined;
}

/** 节点的模型文本长度（公式 = LaTeX 长度、提及 = 0、<br> = 1、文本 = 字符数）。 */
function modelTextLength(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? "").replace(/\u200b/g, "").length;
  if (node.nodeType !== Node.ELEMENT_NODE) return 0;
  const element = node as Element;
  const special = specialModelLength(element);
  if (special !== undefined) return special;
  if ((element as HTMLElement).tagName === "BR") return 1;
  let total = 0;
  for (const child of Array.from(element.childNodes)) total += modelTextLength(child);
  return total;
}

/**
 * DOM 边界 (container, offset) → 模型字符偏移。
 * 与普通 `Range.toString()` 的差别：公式按 LaTeX 源码长度计、提及按 0 计，
 * 与 `textOfSpans` / `splitSpans` 的口径一致，避免带公式/提及的段落拆分错位。
 */
function offsetAt(root: HTMLElement, container: Node, offset: number): number {
  const offsetWithin = (node: Node): number | undefined => {
    if (node === container) {
      if (node.nodeType === Node.TEXT_NODE) {
        return Math.max(0, Math.min(offset, (node.nodeValue ?? "").length));
      }
      const children = Array.from(node.childNodes);
      let sum = 0;
      for (let index = 0; index < offset && index < children.length; index += 1) sum += modelTextLength(children[index]);
      return sum;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return undefined;
    const element = node as Element;
    const special = specialModelLength(element);
    if (special !== undefined) {
      // 选区落在公式/提及内部：按元素起点处理。
      return element.contains(container) ? 0 : undefined;
    }
    if ((element as HTMLElement).tagName === "BR") return undefined;
    let consumed = 0;
    for (const child of Array.from(node.childNodes)) {
      const inner = offsetWithin(child);
      if (inner !== undefined) return consumed + inner;
      consumed += modelTextLength(child);
    }
    return undefined;
  };
  return offsetWithin(root) ?? 0;
}

function caretPoint(root: HTMLElement, offset: number): { node: Node; offset: number } {
  let consumed = 0;
  let last: Node = root;
  let lastOffset = 0;
  const visit = (node: Node): boolean => {
    if (node.nodeType === Node.TEXT_NODE) {
      const length = (node.nodeValue ?? "").replace(/\u200b/g, "").length;
      if (offset <= consumed + length) {
        last = node;
        lastOffset = Math.max(0, Math.min(offset - consumed, (node.nodeValue ?? "").length));
        return true;
      }
      consumed += length;
      return false;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    const element = node as Element;
    const special = specialModelLength(element);
    if (special !== undefined) {
      if (offset <= consumed + special) {
        // 公式/提及内部没有可放置的文本节点：放到元素前面或后面。
        const parent = element.parentNode ?? root;
        last = parent;
        lastOffset = Array.prototype.indexOf.call(parent.childNodes, element);
        if (offset >= consumed + special) lastOffset += 1;
        return true;
      }
      consumed += special;
      return false;
    }
    if ((element as HTMLElement).tagName === "BR") {
      if (offset <= consumed + 1) {
        last = element;
        lastOffset = 0;
        return true;
      }
      consumed += 1;
      return false;
    }
    for (const child of Array.from(element.childNodes)) {
      if (visit(child)) return true;
    }
    return false;
  };
  for (const child of Array.from(root.childNodes)) {
    if (visit(child)) break;
  }
  return { node: last, offset: lastOffset };
}

function setSelection(root: HTMLElement, start: number, end = start): void {
  const selection = window.getSelection();
  if (!selection) return;
  const startPoint = caretPoint(root, start);
  const endPoint = start === end ? startPoint : caretPoint(root, end);
  const range = document.createRange();
  try {
    range.setStart(startPoint.node, startPoint.offset);
    range.setEnd(endPoint.node, endPoint.offset);
  } catch {
    range.selectNodeContents(root);
    range.collapse(false);
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

function selectionRange(root: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== root) return null;
  return range;
}

const MARK_SELECTORS: Record<string, string> = {
  bold: "strong",
  italic: "em",
  underline: "u",
  strike: "s",
  code: "code",
  highlight: "mark",
};

function findEnclosingMark(root: HTMLElement, node: Node, selector: string): HTMLElement | null {
  let cursor: Node | null = node;
  while (cursor && cursor !== root) {
    if (cursor.nodeType === Node.ELEMENT_NODE && (cursor as HTMLElement).matches(selector)) {
      return cursor as HTMLElement;
    }
    cursor = cursor.parentNode;
  }
  return null;
}

function unwrapElement(element: HTMLElement): void {
  const parent = element.parentNode;
  if (!parent) return;
  while (element.firstChild) parent.insertBefore(element.firstChild, element);
  parent.removeChild(element);
}

function wrapRange(range: Range, build: () => HTMLElement): void {
  try {
    range.surroundContents(build());
  } catch {
    const wrapper = build();
    const fragment = range.extractContents();
    wrapper.appendChild(fragment);
    range.insertNode(wrapper);
  }
}

function styleColor(element: HTMLElement, property: "color" | "bg"): string | undefined {
  const style = element.getAttribute("style") ?? "";
  const match =
    property === "color"
      ? /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(style)
      : /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i.exec(style);
  return match?.[1]?.trim();
}

export function InlineEditor(props: InlineEditorProps) {
  const {
    blockId,
    spans,
    readOnly,
    placeholder,
    className,
    style,
    register,
    onChange,
    onKeyDown,
    onFocus,
    onBlur,
    onPasteText,
    onPasteImage,
    onLinkShortcut,
    onSlash,
    onSpecialClick,
    onMention,
    footnoteNumbers,
    focusRequest,
    syncKey,
  } = props;
  const ref = useRef<HTMLDivElement | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onKeyDownRef = useRef(onKeyDown);
  onKeyDownRef.current = onKeyDown;
  const composingRef = useRef(false);
  const syncedKeyRef = useRef(syncKey ?? 0);
  const lastSerializedRef = useRef<string>(spansToHtml(spans, footnoteNumbers));

  const serialize = useCallback((): InlineSpan[] => {
    const element = ref.current;
    if (!element) return spans;
    return readSpansFromDom(element);
  }, [spans]);

  const getOffsets = useCallback(() => {
    const element = ref.current;
    if (!element) return { start: 0, end: 0 };
    const range = selectionRange(element);
    if (!range) return { start: 0, end: 0 };
    const start = offsetAt(element, range.startContainer, range.startOffset);
    const end = offsetAt(element, range.endContainer, range.endOffset);
    return { start: Math.min(start, end), end: Math.max(start, end) };
  }, []);

  const focusAt = useCallback((position: "start" | "end" | number) => {
    const element = ref.current;
    if (!element) return;
    element.focus();
    const length = offsetAt(element, element, element.childNodes.length);
    const target = position === "start" ? 0 : position === "end" ? length : Math.max(0, Math.min(position, length));
    setSelection(element, target);
  }, []);

  const select = useCallback((start: number, end: number) => {
    const element = ref.current;
    if (!element) return;
    element.focus();
    setSelection(element, start, end);
  }, []);

  const format = useCallback((mark: InlineFormat) => {
    const element = ref.current;
    if (!element) return;
    const range = selectionRange(element);
    if (!range) return;
    const hadSelection = !range.collapsed;
    let start = 0;
    let end = 0;
    if (hadSelection) {
      start = offsetAt(element, range.startContainer, range.startOffset);
      end = offsetAt(element, range.endContainer, range.endOffset);
    }
    if (mark.kind === "clear") {
      // 清除选区内的所有行内样式：用纯文本重建该范围。
      const text = range.toString();
      range.deleteContents();
      const node = document.createTextNode(text);
      range.insertNode(node);
      const selection = window.getSelection();
      if (selection) {
        const after = document.createRange();
        after.setStartAfter(node);
        after.collapse(true);
        selection.removeAllRanges();
        selection.addRange(after);
      }
      onChangeRef.current(readSpansFromDom(element));
      return;
    }
    if (mark.kind === "link") {
      if (!hadSelection) return;
      const existing = findEnclosingMark(element, range.startContainer, "a[data-link]");
      if (existing) unwrapElement(existing);
      const anchor = document.createElement("a");
      anchor.href = mark.value;
      anchor.setAttribute("data-link", "1");
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
      wrapRange(range, () => anchor);
    } else if (mark.kind === "color" || mark.kind === "bg") {
      if (!hadSelection) return;
      const cssProp = mark.kind === "color" ? "color" : "background-color";
      const existing = findEnclosingMark(element, range.startContainer, "span[style]");
      const currentVal = existing ? styleColor(existing, mark.kind) : undefined;
      if (!mark.value || (existing && currentVal && currentVal.toLowerCase() === mark.value.toLowerCase())) {
        if (existing) {
          existing.style.removeProperty(cssProp);
          if (!existing.getAttribute("style")?.trim()) unwrapElement(existing);
        }
      } else if (existing && existing.textContent === range.toString()) {
        existing.style.setProperty(cssProp, mark.value);
      } else {
        wrapRange(range, () => {
          const span = document.createElement("span");
          span.style.setProperty(cssProp, mark.value);
          return span;
        });
      }
    } else if (mark.kind === "fontSize") {
      if (!hadSelection) return;
      const existing = findEnclosingMark(element, range.startContainer, "span[style]");
      if (mark.value === null) {
        if (existing) {
          existing.style.removeProperty("font-size");
          if (!existing.getAttribute("style")?.trim()) unwrapElement(existing);
        }
      } else if (existing && existing.textContent === range.toString()) {
        existing.style.setProperty("font-size", `${mark.value}px`);
      } else {
        wrapRange(range, () => {
          const span = document.createElement("span");
          span.style.setProperty("font-size", `${mark.value}px`);
          return span;
        });
      }
    } else {
      const selector = MARK_SELECTORS[mark.kind];
      if (!hadSelection) {
        // 光标处切换后续输入样式：包一个空标记元素，浏览器会在其中输入。
        const active = findEnclosingMark(element, range.startContainer, selector);
        if (active) {
          unwrapElement(active);
        } else {
          const wrapper = document.createElement(selector);
          const text = document.createTextNode("\u200b");
          wrapper.appendChild(text);
          range.insertNode(wrapper);
          const selection = window.getSelection();
          if (selection) {
            const inner = document.createRange();
            inner.setStart(text, 1);
            inner.collapse(true);
            selection.removeAllRanges();
            selection.addRange(inner);
          }
        }
      } else {
        const active = findEnclosingMark(element, range.startContainer, selector);
        if (active) {
          unwrapElement(active);
        } else {
          wrapRange(range, () => document.createElement(selector));
        }
      }
    }
    if (hadSelection) setSelection(element, start, end);
    onChangeRef.current(readSpansFromDom(element));
  }, []);

  const forceSync = useCallback((nextSpans: InlineSpan[]) => {
    const element = ref.current;
    if (!element) return;
    const html = spansToHtml(nextSpans, footnoteNumbers);
    element.innerHTML = html;
    lastSerializedRef.current = html;
  }, []);

  const rect = useCallback(() => {
    const element = ref.current;
    if (!element) return undefined;
    const range = selectionRange(element);
    if (range) {
      const box = range.getBoundingClientRect();
      if (box.width || box.height) return box;
    }
    return element.getBoundingClientRect();
  }, []);

  // 注册给父级（工具栏 / 键盘导航用）。
  useEffect(() => {
    const handle: InlineEditorHandle = { format, getOffsets, focusAt, select, serialize, rect, forceSync };
    register(blockId, handle);
    return () => register(blockId, null);
  }, [blockId, register, format, getOffsets, focusAt, select, serialize, rect, forceSync]);

  // 外部（打开文档 / 撤销 / 服务端刷新）更新内容时同步 DOM，输入过程中不打断光标。
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const html = spansToHtml(spans, footnoteNumbers);
    if (element.innerHTML === html) {
      lastSerializedRef.current = html;
      return;
    }
    const force = syncedKeyRef.current !== (syncKey ?? 0);
    if (force) syncedKeyRef.current = syncKey ?? 0;
    if (document.activeElement === element && !force) return;
    element.innerHTML = html;
    lastSerializedRef.current = html;
  }, [spans, syncKey]);

  // 首次挂载时写入内容。
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const html = spansToHtml(spans, footnoteNumbers);
    if (!element.innerHTML) element.innerHTML = html;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 父级请求聚焦（Enter 换行、上下键、Backspace 合并等）。
  useEffect(() => {
    if (!focusRequest || focusRequest.blockId !== blockId) return;
    const timer = window.setTimeout(() => focusAt(focusRequest.position), 0);
    return () => window.clearTimeout(timer);
  }, [focusRequest, blockId, focusAt]);

  const emitChange = () => {
    const element = ref.current;
    if (!element) return;
    const next = readSpansFromDom(element);
    lastSerializedRef.current = spansToHtml(next, footnoteNumbers);
    onChangeRef.current(next);
    const text = next.map((span) => span.equation ?? span.text).join("");
    const offsets = getOffsets();
    const cursor = Math.max(0, Math.min(offsets.end, text.length));
    // 斜杠菜单：支持行首 `/` 以及句中空白/中文标点后的 `/查询词`（排除 URL 中的 `://` 或路径）。
    if (onSlash) {
      const slashIndex = text.lastIndexOf("/", cursor - 1);
      const prevChar = slashIndex > 0 ? text[slashIndex - 1] ?? "" : "";
      const validBoundary = slashIndex === 0 || /[\s，。；：！？、（【《“‘(]/.test(prevChar);
      const slashQuery = slashIndex >= 0 ? text.slice(slashIndex + 1, cursor) : "";
      if (slashIndex >= 0 && validBoundary && !/[\s/]/.test(slashQuery) && slashQuery.length <= 24) {
        const box = rect();
        onSlash(blockId, {
          query: slashQuery,
          start: slashIndex,
          end: cursor,
          x: box ? box.left : 240,
          y: box ? box.bottom + 6 : 240,
        });
      } else {
        onSlash(blockId, null);
      }
    }
    // 提及菜单：光标前最近一个 @ 且中间没有空白时打开菜单（带查询词）。
    if (onMention) {
      const atIndex = text.lastIndexOf("@", cursor - 1);
      const query = atIndex >= 0 ? text.slice(atIndex + 1, cursor) : "";
      if (atIndex >= 0 && !/\s/.test(query) && cursor - atIndex <= 40) {
        const box = rect();
        onMention({
          query,
          start: atIndex,
          end: cursor,
          x: box ? box.left : 240,
          y: box ? box.bottom + 6 : 240,
        });
      } else {
        onMention(null);
      }
    }
  };

  const insertPlainText = (text: string) => {
    const element = ref.current;
    if (!element) return;
    const range = selectionRange(element);
    if (!range) return;
    range.deleteContents();
    const fragment = document.createDocumentFragment();
    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (index > 0) fragment.appendChild(document.createElement("br"));
      if (line) fragment.appendChild(document.createTextNode(line));
    });
    const lastNode = fragment.lastChild;
    range.insertNode(fragment);
    if (lastNode) {
      const after = document.createRange();
      after.setStartAfter(lastNode);
      after.collapse(true);
      const selection = window.getSelection();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(after);
      }
    }
    emitChange();
  };

  const handleInput = () => {
    if (composingRef.current) return;
    emitChange();
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const element = ref.current;
    if (!element) return;
    const meta = event.metaKey || event.ctrlKey;
    if (meta && event.shiftKey && !event.altKey) {
      const sk = event.key.toLowerCase();
      if (sk === "h") {
        event.preventDefault();
        format({ kind: "highlight" });
        return;
      }
      if (sk === "x") {
        event.preventDefault();
        format({ kind: "strike" });
        return;
      }
    }
    if (meta && !event.shiftKey && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === "k" && onLinkShortcut) {
        event.preventDefault();
        onLinkShortcut();
        return;
      }
      // 注意：Ctrl/⌘+S 被外层捕获为「立即保存」，删除线使用 Ctrl/⌘+Shift+X，行内代码使用 Ctrl/⌘+E。
      const mark: InlineFormat | undefined =
        key === "b"
          ? { kind: "bold" }
          : key === "i"
            ? { kind: "italic" }
            : key === "u"
              ? { kind: "underline" }
              : key === "e"
                ? { kind: "code" }
                : undefined;
      if (mark) {
        event.preventDefault();
        format(mark);
        return;
      }
    }
    const offsets = getOffsets();
    if (onKeyDownRef.current(event, offsets)) return;
    if (event.key === "Enter" && event.shiftKey) {
      event.preventDefault();
      insertPlainText("\n");
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (readOnly) {
      event.preventDefault();
      return;
    }
    // 1. 剪贴板图片直贴（截图 Ctrl+V → 自动上传插入图片块）
    const files = Array.from(event.clipboardData?.files ?? []);
    const imageFile = files.find((f) => /^image\/(png|jpe?g|webp|gif)$/i.test(f.type));
    if (imageFile && onPasteImage) {
      event.preventDefault();
      onPasteImage(imageFile);
      return;
    }
    event.preventDefault();
    const text = event.clipboardData.getData("text/plain");
    const html = event.clipboardData.getData("text/html");
    if (onPasteText && text && /\r?\n/.test(text)) {
      if (onPasteText(text, getOffsets())) return;
    }
    // 2. 单段富文本 HTML 粘贴：通过 readSpansFromDom 安全洗白保留粗体/斜体/代码/颜色/链接
    if (html && !/<(p|div|h[1-6]|ul|ol|li|table|pre|blockquote)\b/i.test(html)) {
      try {
        const doc = new DOMParser().parseFromString(html, "text/html");
        const parsed = readSpansFromDom(doc.body);
        const element = ref.current;
        const range = element ? selectionRange(element) : null;
        if (parsed.length > 0 && element && range) {
          range.deleteContents();
          const holder = document.createElement("span");
          holder.innerHTML = spansToHtml(parsed, footnoteNumbers);
          const frag = document.createDocumentFragment();
          let lastNode: Node | null = null;
          while (holder.firstChild) {
            lastNode = holder.firstChild;
            frag.appendChild(holder.firstChild);
          }
          range.insertNode(frag);
          if (lastNode) {
            const after = document.createRange();
            after.setStartAfter(lastNode);
            after.collapse(true);
            const sel = window.getSelection();
            if (sel) {
              sel.removeAllRanges();
              sel.addRange(after);
            }
          }
          emitChange();
          return;
        }
      } catch {
        // 回退纯文本粘贴
      }
    }
    if (!text) return;
    insertPlainText(text);
  };

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("a[data-link]")) event.preventDefault();
    // 公式 / 提及 / 脚注 / 提醒是 contenteditable=false 的行内元素：点击交给编辑器处理。
    const footnoteElement = target.closest<HTMLElement>("[data-footnote]");
    if (footnoteElement && onSpecialClick) {
      event.preventDefault();
      onSpecialClick({
        kind: "footnote",
        footnote: {
          id: footnoteElement.getAttribute("data-footnote-id") ?? "",
          text: footnoteElement.getAttribute("data-footnote-text") ?? "",
        },
      });
      return;
    }
    const reminderElement = target.closest<HTMLElement>("[data-reminder]");
    if (reminderElement && onSpecialClick) {
      event.preventDefault();
      const text = reminderElement.getAttribute("data-reminder-text") ?? "";
      onSpecialClick({
        kind: "reminder",
        reminder: {
          at: reminderElement.getAttribute("data-reminder-at") ?? "",
          ...(text ? { text } : {}),
          ...(reminderElement.getAttribute("data-reminder-done") === "1" ? { done: true } : {}),
        },
        // Shift+点击 = 打开编辑 / 删除弹层；普通点击 = 切换完成状态。
        withModifier: event.shiftKey,
      });
      return;
    }
    const equation = target.closest<HTMLElement>("[data-equation]");
    if (equation && onSpecialClick) {
      event.preventDefault();
      onSpecialClick({ kind: "equation", latex: equation.getAttribute("data-equation") ?? "" });
      return;
    }
    const mentionElement = target.closest<HTMLElement>("[data-mention]");
    if (mentionElement && onSpecialClick) {
      event.preventDefault();
      const kind = mentionElement.getAttribute("data-mention");
      if (kind === "doc") {
        onSpecialClick({
          kind: "mention",
          mention: {
            kind: "doc",
            id: mentionElement.getAttribute("data-mention-id") ?? "",
            title: mentionElement.getAttribute("data-mention-title") ?? "",
          },
        });
      } else if (kind === "user") {
        onSpecialClick({ kind: "mention", mention: { kind: "user", name: mentionElement.getAttribute("data-mention-name") ?? "" } });
      }
    }
  };

  return (
    <div
      ref={ref}
      className={`doc-inline ${className ?? ""}`}
      style={style}
      contentEditable={!readOnly}
      suppressContentEditableWarning
      role="textbox"
      aria-multiline="true"
      aria-readonly={readOnly ? true : undefined}
      aria-label={placeholder}
      data-placeholder={placeholder}
      data-inline-block={blockId}
      onInput={handleInput}
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={() => {
        composingRef.current = false;
        emitChange();
      }}
      onFocus={() => onFocus?.(blockId)}
      onBlur={() => onBlur?.()}
      onClick={handleClick}
    />
  );
}
