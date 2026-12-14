/**
 * 在线文档编辑器（OfficeEditor）。
 *
 * 结构：顶栏（返回 / 图标 / 标题 / 保存状态 / 收藏 / 评论 / 版本 / 导出）
 *      + 格式栏（行内样式、撤销重做）
 *      + 画布（封面、标题、块编辑区、字数）
 *      + 右侧面板（评论、版本历史）与各类浮层菜单。
 *
 * 状态策略：`contentRef` 是编辑期间的即时真相，任何变更都先改模型、再重渲染，
 * 800ms 防抖后整篇 PATCH 到服务端；撤销/重做基于内容快照，不依赖浏览器行为。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import type { OfficeEditorProps } from "../surface";
import type { OfficeNotify } from "../types";
import { ApiError, getCurrentUser } from "../../../api";
import * as docApi from "./api";
import { BlockList, StaticBlocks, type BlockBridge, type DropTarget } from "./blocks";
import type { FocusRequest, InlineEditorHandle, InlineFormat, MentionTrigger, SlashTrigger } from "./InlineEditor";
import { MERMAID_TEMPLATES } from "./mermaid-svg";
import {
  DOCS_AI_ACTION_OPTIONS,
  MAX_AI_INSTRUCTION,
  aiMarkdownToBlocks,
  buildDocAiRequest,
  renderAiMarkdownHtml,
  validateDocAiRequest,
} from "./ai";
// Batch 13：与文档对话（Ask AI）面板与前端纯逻辑（请求体 / 历史 / 校验 / 引用片段）。
import {
  ASK_EMPTY_QUESTION_MESSAGE,
  buildDocsAskRequest,
  historyFromAskMessages,
  validateAskQuestion,
  type AskChatMessage,
} from "./ask";
import { AskPanel } from "./AskPanel";
// Batch 11：整篇 AI 翻译（生成副本）的前端纯逻辑与文案。
import {
  MAX_TRANSLATE_TITLE,
  TRANSLATED_BADGE_LABEL,
  TRANSLATE_TARGET_OPTIONS,
  buildTranslateRequest,
  formatTranslateBytes,
  translateTargetLabel,
  translatedFromDescription,
  type TranslateTargetChoice,
} from "./translate";
import {
  BLOCK_TYPE_DEFS,
  BLOCK_TYPE_LABEL,
  DOC_ICON_POSITIONS,
  DOC_ICON_SIZES,
  HEADING_LEVELS,
  IMAGE_MASKS,
  IMAGE_MASK_LABELS,
  MAX_EQUATION_LATEX,
  MAX_FOOTNOTE_TEXT,
  MAX_IMAGE_CROP_SUM,
  MAX_REMINDER_TEXT,
  MAX_TOC_HIDDEN_HEADING_TEXT,
  MAX_TOC_HIDDEN_HEADINGS,
  MAX_QUOTE_CONTAINER_CHILDREN,
  QUOTE_CONTAINER_STYLES,
  QUOTE_CONTAINER_STYLE_HINTS,
  QUOTE_CONTAINER_STYLE_LABELS,
  SUBPAGE_DEPTHS,
  SUBPAGE_DEPTH_LABELS,
  TOC_LEVELS,
  TOC_STYLES,
  TOC_STYLE_LABELS,
  buildTocEntries,
  canMoveBlockInTree,
  cloneBlockDeep,
  columnIndexToLabel,
  contentSignature,
  contentStats,
  convertBlock,
  createBlock,
  cropEdgeMax,
  filterTocEntries,
  findBlockLocation,
  flattenBlocks,
  flattenComments,
  footnoteNumbering,
  formatReminderAt,
  iconPositionOf,
  iconSizeOf,
  imageCommentPins,
  imageCropLabel,
  imageCropOf,
  imageCropStyles,
  imageMaskOf,
  insertBlockAfter,
  insertEquationInSpans,
  insertFootnoteInSpans,
  insertMentionInSpans,
  insertReminderInSpans,
  isContentLocked,
  isInlineBlock,
  isQuoteContainerChildType,
  moveBlockInTree,
  normalizeAnchorRect,
  normalizeColumnRatios,
  normalizeImageCrop,
  quoteContainerParentOf,
  quoteContainerStyleOf,
  removeBlockFromTree,
  removeFootnoteInSpans,
  removeInlineEquation,
  removeReminderInSpans,
  replaceInlineEquation,
  replaceRangeWithTextInSpans,
  reminderLabel,
  sanitizeReminderAt,
  splitSpans,
  subpageHideEmptyOf,
  subpageShowDepthOf,
  textOfSpans,
  tocConfigOf,
  toggleReminderDoneInSpans,
  updateFootnoteInSpans,
  updateReminderInSpans,
  withDocLock,
  withIconPrefs,
  withQuoteContainerStyle,
  withSubpageSettings,
  withTocSettings,
  type TocConfig,
  type TocSettingsPatch,
} from "./model";
// Batch 9：块多选与批量操作纯逻辑（复制 / 剪切 / 粘贴 / 缩进 / 转换矩阵见 selection.ts）。
import {
  BATCH_CONVERT_TYPES,
  convertBlocks as convertBlocksBatch,
  copyBlocks as copyBlocksBatch,
  cutBlocks as cutBlocksBatch,
  indentBlocks as indentBlocksBatch,
  pasteBlocks as pasteBlocksBatch,
  rangeBlocks,
  selectedBlockIds,
} from "./selection";
import { renderEquationHtml, validateLatex } from "./katex";
import { ImageDialog } from "./ImageDialog";
import { findMatches, replaceMatches, type FindMatch } from "./find";
import { planSmartFormat, type SmartFormatPlan } from "./smart-format";
import { SHORTCUT_GROUPS } from "./shortcuts";
import { CommentsPanel, OutlinePanel, VersionsPanel } from "./panels";
// Batch 7：导出长图（PNG）。纯函数在 image-export.ts（可 Node 单测），
// KaTeX 官方样式表用 `?raw` 引入，随 SVG foreignObject 一起内联（公式在 PNG 里保持排版）。
import { exportLongImage, longImageCss, normalizeLongImageWidth } from "./image-export";
import katexRawCss from "katex/dist/katex.min.css?raw";
import {
  applyBlockFormat,
  applyInlineMarks,
  captureFormat,
  type FormatSnapshot,
} from "./format-painter";
import { REVISION_CONFLICT_MESSAGE, formatRevision, isRevisionConflict, revisionOf } from "./revision";
import {
  DOC_PAGE_MARGIN_OPTIONS,
  DOC_PAGE_ORIENTATION_OPTIONS,
  DOC_PAGE_SIZE_OPTIONS,
  MAX_START_PAGE,
  effectivePageSetup,
  normalizePageSetup,
  pageLabel,
  pagePrintCss,
  pageSetupLabel,
  pageSetupPrintCss,
  pageStyleVars,
  replacePageVars,
  resolveDocPage,
  sanitizeStartPage,
} from "./page";
import { COVER_PRESETS, CoverPicker, ConfirmDialog, EmojiPicker, Modal, PromptDialog, coverBackgroundStyle } from "./ui";
// Batch 16：阅读态（只读预览）纯逻辑（URL 查询串 / 状态迁移 / 徽标与提示文案）。
import {
  READ_MODE_COMMENT_NOTICE,
  nextReadMode,
  parseReadMode,
  readModeBadge,
  readModeHref,
  readModeNotice,
  readModeToggleLabel,
} from "./read-mode";

// Batch 12：文档演示模式（全屏分页放映，只读渲染；纯逻辑在 present.ts）。
import { DocPresenter } from "./present-view";
import type {
  Align,
  BlockType,
  DocAiRequest,
  DocBlock,
  DocComment,
  DocContent,
  DocIconPosition,
  DocIconSize,
  DocMeta,
  DocPage,
  DocPageSetup,
  DocSubpageNode,
  DocsAiAction,
  DocsItem,
  DocTocEntry,
  EmbedKind,
  Footnote,
  ImageCommentRect,
  ImageCrop,
  ImageMask,
  InlineSpan,
  Mention,
  QuoteContainerStyle,
  Reminder,
} from "./types";

type SaveState = "idle" | "saving" | "saved" | "error" | "refreshed";

const SAVE_LABEL: Record<SaveState, string> = {
  idle: "",
  saving: "保存中…",
  saved: "已保存",
  error: "保存失败，点击重试",
  refreshed: "已刷新",
};

const TEXT_COLORS = [
  "#0e1116", "#646a73", "#d83931", "#de7802", "#dc9b04",
  "#2ea121", "#14a9c9", "#245bdb", "#6425d0", "#c41d7f",
];
const BG_COLORS = [
  "#fff3b0", "#fde2e2", "#ffe8d6", "#e7f6ec", "#e6f7fb",
  "#e8f0ff", "#f2ecfd", "#fdeaf3", "#f2f4f6", "#edf1f5",
];
const FONT_SIZE_OPTIONS = [12, 14, 15, 16, 18, 20, 24, 28, 32] as const;

/** 智能排版报告（Batch 10）：plan 是纯函数预计算的结果，applied 表示已写入正文。 */
interface SmartFormatReportState {
  plan: SmartFormatPlan;
  trimTables: boolean;
  applied: boolean;
}

function cloneContent(content: DocContent): DocContent {
  return JSON.parse(JSON.stringify(content)) as DocContent;
}

/**
 * 同一窗口的写请求串行化：正文自动保存与标题/图标/收藏的 PATCH 都带
 * expectedRevision，如果两个请求同时用同一个版本发出，后一个会自己撞自己的
 * 409。发送前等待另一类写在途完成（最多 3s），真正的外部冲突才弹「已刷新」。
 */
async function waitForWriteFlag(flag: { current: boolean }, timeoutMs = 3_000): Promise<void> {
  const started = Date.now();
  while (flag.current && Date.now() - started < timeoutMs) {
    await new Promise((resolve) => window.setTimeout(resolve, 25));
  }
}

/** 403 locked：文档被锁定导致正文写入被拒绝（不是版本冲突，不应无限自动重试）。 */
function isLockedError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.message.includes("已锁定");
}

function blockById(blocks: DocBlock[], id: string): DocBlock | undefined {
  return findBlockLocation(blocks, id)?.block;
}

/**
 * 在 contentEditable 根节点里把「字符偏移区间」换算成 DOM Range（查找高亮用）。
 * 与 InlineEditor 的 offsetAt 同一套口径：`<br>` 计 1 个字符。
 */
function rangeForOffsets(root: HTMLElement, start: number, end: number): Range | undefined {
  const locate = (target: number): { node: Node; offset: number } | undefined => {
    let consumed = 0;
    let result: { node: Node; offset: number } | undefined;
    const visit = (node: Node): void => {
      if (result) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const length = (node.nodeValue ?? "").length;
        if (target <= consumed + length) result = { node, offset: target - consumed };
        else consumed += length;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const element = node as HTMLElement;
      if (element.tagName === "BR") {
        if (target <= consumed) {
          const parent = element.parentNode;
          if (parent) result = { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, element) };
        } else {
          consumed += 1;
        }
        return;
      }
      for (const child of Array.from(element.childNodes)) {
        visit(child);
        if (result) return;
      }
    };
    for (const child of Array.from(root.childNodes)) {
      visit(child);
      if (result) break;
    }
    return result;
  };
  const startPoint = locate(start);
  const endPoint = locate(end);
  if (!startPoint || !endPoint) return undefined;
  try {
    const range = document.createRange();
    range.setStart(startPoint.node, startPoint.offset);
    range.setEnd(endPoint.node, endPoint.offset);
    return range;
  } catch {
    return undefined;
  }
}

interface FindRect {
  left: number;
  top: number;
  width: number;
  height: number;
  active: boolean;
}

/** 查找命中高亮层：用 DOM Range 的 client rect 绝对定位，不修改 contentEditable 的内容。 */
function FindHighlightLayer({
  canvasRef,
  matches,
  activeIndex,
  contentKey,
}: {
  canvasRef: { current: HTMLDivElement | null };
  matches: FindMatch[];
  activeIndex: number;
  contentKey: number;
}) {
  const [rects, setRects] = useState<FindRect[]>([]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      setRects([]);
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      const canvasRect = canvas.getBoundingClientRect();
      const next: FindRect[] = [];
      matches.forEach((match, matchIndex) => {
        if (match.kind !== "inline") return;
        const root = canvas.querySelector<HTMLElement>(`[data-inline-block="${match.blockId}"]`);
        if (!root) return;
        const range = rangeForOffsets(root, match.start, match.end);
        if (!range) return;
        for (const rect of Array.from(range.getClientRects())) {
          if (rect.width < 1 || rect.height < 1) continue;
          next.push({
            left: rect.left - canvasRect.left + canvas.scrollLeft,
            top: rect.top - canvasRect.top + canvas.scrollTop,
            width: rect.width,
            height: rect.height,
            active: matchIndex === activeIndex,
          });
        }
      });
      setRects(next);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [canvasRef, matches, activeIndex, contentKey]);
  return (
    <div className="doc-find-layer" aria-hidden="true">
      {rects.map((rect, index) => (
        <mark
          key={index}
          className={`doc-find-hit ${rect.active ? "active" : ""}`}
          style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
        />
      ))}
    </div>
  );
}

function plainBlockText(block: DocBlock): string {
  if (block.type === "code") return block.text ?? "";
  if (block.type === "image") return block.alt ?? "";
  if (block.type === "table") return (block.rows ?? []).map((row) => row.join(" ")).join("\n");
  return textOfSpans(block.spans);
}

function marksAt(spans: InlineSpan[] | undefined, offset: number): Record<string, boolean | string | number> {
  if (!spans?.length) return {};
  let cursor = 0;
  for (const span of spans) {
    if (offset <= cursor + span.text.length) {
      const marks: Record<string, boolean | string | number> = {};
      if (span.bold) marks.bold = true;
      if (span.italic) marks.italic = true;
      if (span.underline) marks.underline = true;
      if (span.strike) marks.strike = true;
      if (span.code) marks.code = true;
      if (span.highlight) marks.highlight = true;
      if (span.color) marks.color = span.color;
      if (span.bg) marks.bg = span.bg;
      if (span.fontSize) marks.fontSize = span.fontSize;
      if (span.link) marks.link = span.link;
      return marks;
    }
    cursor += span.text.length;
  }
  return {};
}

type Shortcut =
  | { kind: "heading"; level: number; length: number }
  | { kind: "bulleted_list" | "numbered_list" | "todo" | "quote"; length: number; checked?: boolean }
  | { kind: "code"; language?: string }
  | { kind: "equation" }
  | { kind: "divider" };

function detectShortcut(text: string): Shortcut | undefined {
  // Batch 15：Markdown 快捷输入支持 # ~ ######（H1–H6）。
  const heading = /^(#{1,6})\s/.exec(text);
  if (heading) return { kind: "heading", level: heading[1].length, length: heading[0].length };
  if (/^[-*+]\s/.test(text)) return { kind: "bulleted_list", length: 2 };
  if (/^\d{1,3}[.)]\s/.test(text)) return { kind: "numbered_list", length: /^\d{1,3}[.)]\s/.exec(text)![0].length };
  if (/^\[\s?\]\s/.test(text)) return { kind: "todo", length: 4, checked: false };
  if (/^\[x\]\s/i.test(text)) return { kind: "todo", length: 4, checked: true };
  if (/^>\s/.test(text)) return { kind: "quote", length: 2 };
  if (text === "```") return { kind: "code" };
  const codeLang = /^```([A-Za-z0-9_+#-]{1,20})\s$/.exec(text);
  if (codeLang) return { kind: "code", language: codeLang[1].toLowerCase() };
  if (text === "$$") return { kind: "equation" };
  if (text === "---") return { kind: "divider" };
  return undefined;
}

/** 检测单段行内 Markdown 自动转换（`**粗体**` / `` `代码` `` / `~~删除线~~` / `[链接](https://...)` / `$公式$`）。 */
function detectInlineMarkdown(spans: InlineSpan[]): { spans: InlineSpan[]; caret: number } | null {
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
    if (span.equation || span.mention || span.footnote || span.reminder || span.code) continue;
    const t = span.text;
    if (!t) continue;
    // [text](https://...)
    const linkMatch = /\[([^\]\n]{1,120})\]\((https?:\/\/[^\s)\n]{1,500})\)$/.exec(t);
    if (linkMatch) {
      const before = t.slice(0, linkMatch.index);
      const prefixLen = spans.slice(0, i).reduce((acc, s) => acc + (s.equation?.length ?? s.text.length), 0) + before.length;
      const next: InlineSpan[] = [
        ...spans.slice(0, i),
        ...(before ? [{ ...span, text: before }] : []),
        { ...span, text: linkMatch[1], link: linkMatch[2] },
        ...spans.slice(i + 1),
      ];
      return { spans: next, caret: prefixLen + linkMatch[1].length };
    }
    // **bold**
    const boldMatch = /\*\*([^*\n]{1,200})\*\*$/.exec(t);
    if (boldMatch && !span.bold) {
      const before = t.slice(0, boldMatch.index);
      const prefixLen = spans.slice(0, i).reduce((acc, s) => acc + (s.equation?.length ?? s.text.length), 0) + before.length;
      const next: InlineSpan[] = [
        ...spans.slice(0, i),
        ...(before ? [{ ...span, text: before }] : []),
        { ...span, text: boldMatch[1], bold: true },
        ...spans.slice(i + 1),
      ];
      return { spans: next, caret: prefixLen + boldMatch[1].length };
    }
    // ~~strike~~
    const strikeMatch = /~~([^~\n]{1,200})~~$/.exec(t);
    if (strikeMatch && !span.strike) {
      const before = t.slice(0, strikeMatch.index);
      const prefixLen = spans.slice(0, i).reduce((acc, s) => acc + (s.equation?.length ?? s.text.length), 0) + before.length;
      const next: InlineSpan[] = [
        ...spans.slice(0, i),
        ...(before ? [{ ...span, text: before }] : []),
        { ...span, text: strikeMatch[1], strike: true },
        ...spans.slice(i + 1),
      ];
      return { spans: next, caret: prefixLen + strikeMatch[1].length };
    }
    // `code`
    const codeMatch = /(?:^|[^`])`([^`\n]{1,200})`$|\A`([^`\n]{1,200})`$/.exec(t) ?? /`([^`\n]{1,200})`$|\b/.exec("");
    if (codeMatch && (codeMatch[1] || codeMatch[2])) {
      const inner = codeMatch[1] ?? codeMatch[2]!;
      const rawStart = t.lastIndexOf(`\`${inner}\``);
      if (rawStart >= 0 && (rawStart === 0 || t[rawStart - 1] !== "`")) {
        const before = t.slice(0, rawStart);
        const prefixLen = spans.slice(0, i).reduce((acc, s) => acc + (s.equation?.length ?? s.text.length), 0) + before.length;
        const next: InlineSpan[] = [
          ...spans.slice(0, i),
          ...(before ? [{ ...span, text: before }] : []),
          { ...span, text: inner, code: true },
          ...spans.slice(i + 1),
        ];
        return { spans: next, caret: prefixLen + inner.length };
      }
    }
    // $latex$ (exclude $$ and prices like $100 followed by space without closing $)
    const eqMatch = /(?:^|[^$\\])\$([^$\n]{1,120})\$$/.exec(t);
    if (eqMatch && eqMatch[1] && !/^\d+(\.\d+)?$/.test(eqMatch[1].trim())) {
      const inner = eqMatch[1].trim();
      const rawStart = t.lastIndexOf(`$${eqMatch[1]}$`);
      if (rawStart >= 0 && inner) {
        const before = t.slice(0, rawStart);
        const prefixLen = spans.slice(0, i).reduce((acc, s) => acc + (s.equation?.length ?? s.text.length), 0) + before.length;
        const next: InlineSpan[] = [
          ...spans.slice(0, i),
          ...(before ? [{ ...span, text: before }] : []),
          { text: "", equation: inner },
          ...spans.slice(i + 1),
        ];
        return { spans: next, caret: prefixLen + inner.length };
      }
    }
  }
  return null;
}

interface MenuState {
  blockId: string;
  x: number;
  y: number;
}

interface SlashState extends MenuState {
  query: string;
  start: number;
  end: number;
}

interface DialogState {
  blockId: string;
  url: string;
  alt: string;
  title: string;
}

function clampMenu(x: number, y: number): { x: number; y: number } {
  const width = 250;
  const height = 360;
  return {
    x: Math.max(8, Math.min(x, window.innerWidth - width - 12)),
    y: Math.max(8, Math.min(y, window.innerHeight - height - 12)),
  };
}

/** 公式编辑弹层的三种入口：插入行内公式 / 编辑行内公式 / 编辑公式块。 */
type EquationDialogState =
  | { mode: "inline-insert"; blockId: string; start: number; latex: string }
  | { mode: "inline-edit"; blockId: string; latex: string }
  | { mode: "block"; blockId: string; latex: string };

/** @ 提及菜单状态：query 是 @ 后的输入，[start,end) 是要被提及替换的模型区间。 */
interface MentionMenuState {
  blockId: string;
  query: string;
  start: number;
  end: number;
  x: number;
  y: number;
}

/** 脚注弹层（Batch 5）：在光标处插入 / 点击已插入的脚注上标编辑或删除。 */
type FootnoteDialogState =
  | { mode: "insert"; blockId: string; offset: number }
  | { mode: "edit"; blockId: string; footnote: Footnote };

/** 提醒弹层（Batch 5）：@ 菜单 / `/提醒` 插入，点击胶囊切换完成状态。 */
type ReminderDialogState =
  | { mode: "insert"; blockId: string; start: number; end: number }
  | { mode: "edit"; blockId: string; reminder: Reminder };

function FloatingMenu({
  x,
  y,
  onClose,
  children,
  className,
}: {
  x: number;
  y: number;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <>
      <div className="doc-menu-overlay" onMouseDown={onClose} />
      <div
        className={`office-menu doc-menu ${className ?? ""}`}
        style={{ left: x, top: y }}
        role="menu"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </>
  );
}

function DocEditor({
  id,
  onClose,
  notify,
  onOpenDoc,
}: OfficeEditorProps & { onOpenDoc?: (id: string) => void }) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [item, setItem] = useState<DocsItem | null>(null);
  const [content, setContent] = useState<DocContent>({ schema: 1, blocks: [] });
  const [title, setTitle] = useState("");
  const [icon, setIcon] = useState<string | undefined>(undefined);
  const [cover, setCover] = useState<string | undefined>(undefined);
  const [starred, setStarred] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  /** 最近一次从服务端读到的 revision（顶栏显示 `vN`，保存时作为 expectedRevision）。 */
  const [revision, setRevision] = useState(1);
  const [syncKey, setSyncKey] = useState(0);
  const [selection, setSelection] = useState<{ blockId: string; start: number; end: number } | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | undefined>(undefined);
  const [panel, setPanel] = useState<"comments" | "versions" | "outline" | null>(null);
  const [commentAnchor, setCommentAnchor] = useState<string | null>(null);
  const [commentQuoteText, setCommentQuoteText] = useState<string | null>(null);
  const [comments, setComments] = useState<DocComment[]>([]);
  const [selectionBubblePos, setSelectionBubblePos] = useState<{ x: number; y: number } | null>(null);
  const [infoPopoverOpen, setInfoPopoverOpen] = useState(false);
  const [addQuery, setAddQuery] = useState("");
  const [slashIndex, setSlashIndex] = useState(0);
  const [mentionIndex, setMentionIndex] = useState(0);
  /** 图片区域评论（Batch 6）：面板中短暂高亮的评论 id + 图片上闪烁的区域。 */
  const [commentHighlight, setCommentHighlight] = useState<string | null>(null);
  const [imageFlash, setImageFlash] = useState<{ blockId: string; rect: ImageCommentRect; nonce: number } | null>(null);
  /** 从图片框选新评论后递增：让已打开的评论面板重新拉取列表。 */
  const [commentsRefresh, setCommentsRefresh] = useState(0);
  const [addMenu, setAddMenu] = useState<MenuState | null>(null);
  const [blockMenu, setBlockMenu] = useState<MenuState | null>(null);
  const [exportMenu, setExportMenu] = useState(false);
  // Batch 7：导出长图（PNG）——导出中渲染一份隐藏的只读正文供 canvas 光栅化。
  const [imageExporting, setImageExporting] = useState(false);
  const [imageSourceWidth, setImageSourceWidth] = useState(794);
  const [pageMenu, setPageMenu] = useState(false);
  const [iconMenu, setIconMenu] = useState(false);
  const [coverPicker, setCoverPicker] = useState(false);
  // Batch 4：文档锁定（只读）+ 图标展示偏好（大小 / 位置，存 DocContent.meta）。
  const [locked, setLocked] = useState(false);
  const [unlockConfirm, setUnlockConfirm] = useState(false);
  /**
   * Batch 16：阅读态（只读预览）。**纯前端 UI 状态**：不写库、不发 PATCH、不改模型；
   * 初始值来自 URL `?read=1`（刷新后保持），切换时用 history.replaceState 同步 URL。
   */
  const [readMode, setReadMode] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return parseReadMode(window.location.search);
  });
  const [iconSize, setIconSize] = useState<DocIconSize>("md");
  const [iconPosition, setIconPosition] = useState<DocIconPosition>("left");
  const [cropDialog, setCropDialog] = useState<{ blockId: string } | null>(null);
  const [colorMenu, setColorMenu] = useState<"color" | "bg" | null>(null);
  const [slash, setSlash] = useState<SlashState | null>(null);
  const [imageDialog, setImageDialog] = useState<DialogState | null>(null);
  const [bookmarkDialog, setBookmarkDialog] = useState<DialogState | null>(null);
  const [linkDialog, setLinkDialog] = useState<{ url: string } | null>(null);
  const [embedDialog, setEmbedDialog] = useState<{ blockId: string; url: string; title: string; kind: EmbedKind } | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findReplacement, setFindReplacement] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [fileUploading, setFileUploading] = useState<string | null>(null);
  const [trashConfirm, setTrashConfirm] = useState(false);
  const [draggingBlockId, setDraggingBlockId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  /** 公式编辑弹层（Batch 2）：行内插入 / 行内编辑 / 公式块编辑。 */
  const [equationDialog, setEquationDialog] = useState<EquationDialogState | null>(null);
  /** @ 提及菜单（Batch 2）：文档列表来自 docs 列表 API，最多 8 条。 */
  const [mentionMenu, setMentionMenu] = useState<MentionMenuState | null>(null);
  const [mentionDocs, setMentionDocs] = useState<DocsItem[]>([]);
  /** 页面树（Batch 3 / Batch 9）：当前文档的直接子页面（depth=2 时含一层孙页面）。 */
  const [subpages, setSubpages] = useState<DocSubpageNode[]>([]);
  const [subpagesLoading, setSubpagesLoading] = useState(false);
  const [creatingSubpage, setCreatingSubpage] = useState(false);
  /** 格式刷（Batch 3）：非空表示已复制格式、等待点击目标块应用；Esc / 再次点击取消。 */
  const [formatPainter, setFormatPainter] = useState<FormatSnapshot | null>(null);
  /** 脚注 / 日期提醒弹层（Batch 5）。 */
  const [footnoteDialog, setFootnoteDialog] = useState<FootnoteDialogState | null>(null);
  const [reminderDialog, setReminderDialog] = useState<ReminderDialogState | null>(null);
  /** AI 写作助手（Batch 5）：面板、请求状态、结果与打开面板时捕获的选区。 */
  const [aiOpen, setAiOpen] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiInstruction, setAiInstruction] = useState("");
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<{ action: DocsAiAction; text: string; model: string } | null>(null);
  const [aiSelection, setAiSelection] = useState<{ blockId: string; start: number; end: number; text: string } | null>(null);
  /** 与文档对话（Batch 13）：面板、聊天消息、输入、打开时的选区、状态与插入提示。 */
  const [askOpen, setAskOpen] = useState(false);
  const [askMessages, setAskMessages] = useState<AskChatMessage[]>([]);
  const [askInput, setAskInput] = useState("");
  const [askLoading, setAskLoading] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [askNotice, setAskNotice] = useState<string | null>(null);
  const [askSelection, setAskSelection] = useState("");
  /** 聊天消息 id 的单调序号（Date.now 相同毫秒时仍保证 key 唯一）。 */
  const askSeqRef = useRef(0);
  /** 整篇 AI 翻译（Batch 11）：目标语言 / 可选译文标题 / loading / 错误。 */
  const [translateTarget, setTranslateTarget] = useState<TranslateTargetChoice>("auto");
  const [translateTitle, setTranslateTitle] = useState("");
  const [translateLoading, setTranslateLoading] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  /** 块多选（Batch 9）：非输入态下 Shift/Ctrl（⌘）+点击 / Ctrl（⌘）+A 选择的块 id。 */
  const [blockSelection, setBlockSelection] = useState<string[]>([]);
  /** 内部块剪贴板（Batch 9）：复制 = 全新 id 副本；剪切 = 保留原 id，粘贴回本文档即原地移动。 */
  const [blockClipboard, setBlockClipboard] = useState<{ blocks: DocBlock[]; mode: "copy" | "cut" } | null>(null);
  /**
   * 标题折叠（Batch 15）：已折叠的标题块 id 集合。**会话级 UI 状态，不写库**；
   * DocEditor 以文档 id 为 key，切换文档即重置。折叠只影响渲染，多选 / 复制 /
   * 移动等操作仍基于完整 content 模型（见 model.ts foldVisibleBlocks 注释）。
   */
  const [foldedHeadingIds, setFoldedHeadingIds] = useState<Set<string>>(() => new Set());
  /** subpage_list 块显示设置弹层（Batch 9：显示层级 / 空态隐藏）。 */
  const [subpageSettings, setSubpageSettings] = useState<{ blockId: string; x: number; y: number } | null>(null);
  /** 目录块设置弹层（Batch 10：层级 / 隐藏标题 / 页码 / 样式）。 */
  const [tocSettings, setTocSettings] = useState<{ blockId: string; x: number; y: number } | null>(null);
  /** 智能排版报告（Batch 10）：先预览，应用后保留撤销入口。 */
  const [smartFormat, setSmartFormat] = useState<SmartFormatReportState | null>(null);
  /** 文档演示模式（Batch 12）：全屏分页放映遮罩是否打开。 */
  const [presentOpen, setPresentOpen] = useState(false);

  const contentRef = useRef<DocContent>(content);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef("");
  /** Batch 16：阅读态 / 锁定状态在回调闭包里读取最新值（URL 同步、Esc 提示、评论标记只读）。 */
  const readModeRef = useRef(readMode);
  const lockedRef = useRef(locked);
  const editorHandles = useRef(new Map<string, InlineEditorHandle>());
  /** 文件块上传：隐藏 input + 当前等待上传的块 id。 */
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingFileBlockRef = useRef<string | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const metaSavingRef = useRef(false);
  const revisionRef = useRef(1);
  /** 冲突刷新失败时阻止自动重试循环，直到用户下一次编辑。 */
  const conflictPendingRef = useRef(false);
  const saveTimer = useRef<number | null>(null);
  const metaPatchRef = useRef<Record<string, unknown>>({});
  const metaTimer = useRef<number | null>(null);
  /** 图片区域评论（Batch 6）：高亮评论 / 闪烁图片区域的自动清除定时器。 */
  const commentHighlightTimer = useRef<number | null>(null);
  const imageFlashTimer = useRef<number | null>(null);
  /** 导出长图（Batch 7）：隐藏的只读渲染节点 + 防止 effect 重复启动。 */
  const imageSourceRef = useRef<HTMLDivElement | null>(null);
  const imageExportRunRef = useRef(false);
  const historyRef = useRef<{ past: DocContent[]; future: DocContent[]; lastAt: number }>({
    past: [],
    future: [],
    lastAt: 0,
  });
  const selectionRef = useRef(selection);
  /** 块多选锚点 / 剪贴板（Batch 9）：快捷键在 window 捕获层处理，用 ref 读最新值。 */
  const blockAnchorRef = useRef<string | null>(null);
  const blockSelectionRef = useRef<string[]>([]);
  const blockClipboardRef = useRef<{ blocks: DocBlock[]; mode: "copy" | "cut" } | null>(null);
  /** 编辑器根节点：多选后把焦点收进来，保证 Delete / Tab 等快捷键能被根捕获。 */
  const editorRootRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const linkSelectionRef = useRef<{ blockId: string; start: number; end: number } | null>(null);
  const flushSaveRef = useRef<(force?: boolean) => Promise<boolean>>(async () => true);
  const slashRef = useRef<SlashState | null>(slash);
  const slashIndexRef = useRef(0);
  const mentionMenuRef = useRef<MentionMenuState | null>(mentionMenu);
  const mentionIndexRef = useRef(0);
  const applySlashOptionRef = useRef<
    (
      type: BlockType,
      level?: number,
      special?: "footnote" | "reminder" | "mermaid-flowchart" | "mermaid-mindmap" | "mermaid-sequence",
      overrideSlash?: SlashState,
    ) => void
  >(() => undefined);
  const insertMentionRef = useRef<(mention: Mention) => void>(() => undefined);

  slashRef.current = slash;
  slashIndexRef.current = slashIndex;
  mentionMenuRef.current = mentionMenu;
  mentionIndexRef.current = mentionIndex;

  contentRef.current = content;
  titleRef.current = title;
  selectionRef.current = selection;
  // Batch 16：阅读态 / 锁定状态的 ref 同步（回调 / window 监听器读取最新值）。
  readModeRef.current = readMode;
  lockedRef.current = locked;
  // Batch 9：快捷键 / 鼠标回调在 window 捕获层读取最新多选与内部剪贴板，必须每次渲染同步 ref。
  blockSelectionRef.current = blockSelection;
  blockClipboardRef.current = blockClipboard;

  // ------------------------------------------------------------------ loading
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      if (metaTimer.current) window.clearTimeout(metaTimer.current);
      if (commentHighlightTimer.current) window.clearTimeout(commentHighlightTimer.current);
      if (imageFlashTimer.current) window.clearTimeout(imageFlashTimer.current);
    };
  }, []);

  const applyLoaded = useCallback((payload: { item: DocsItem; content: DocContent }) => {
    // 空白文档先放一个空段落，用户打开即可直接输入（首次输入后随正文一起保存）。
    const initialContent: DocContent =
      payload.content.blocks.length > 0
        ? payload.content
        : { schema: 1, blocks: [createBlock("paragraph")] };
    contentRef.current = initialContent;
    setContent(initialContent);
    setItem(payload.item);
    setTitle(payload.item.title);
    setIcon(payload.item.icon);
    setCover(payload.item.cover);
    setLocked(isContentLocked(payload.content));
    setIconSize(iconSizeOf(payload.content));
    setIconPosition(iconPositionOf(payload.content));
    setStarred(payload.item.starred);
    revisionRef.current = revisionOf(payload, revisionRef.current);
    setRevision(revisionRef.current);
    conflictPendingRef.current = false;
    setSaveState("idle");
    setSyncKey((value) => value + 1);
    historyRef.current = { past: [], future: [], lastAt: 0 };
    dirtyRef.current = false;
  }, []);

  /** 用写响应里的 revision 更新本地版本（响应缺失时保持原值）。 */
  const applyRevision = useCallback((next: number | undefined) => {
    if (typeof next !== "number" || !Number.isFinite(next) || next < 1) return;
    revisionRef.current = Math.trunc(next);
    setRevision(revisionRef.current);
  }, []);

  /** 加载当前文档的直接子页面（页面树 / subpage_list 块）。Batch 9 固定取 2 层，
   * 让 subpage_list 块的「显示层级 = 2」设置可以直接渲染孙页面。 */
  const refreshSubpages = useCallback(async () => {
    setSubpagesLoading(true);
    try {
      const list = await docApi.listSubpages(id, 2);
      if (mountedRef.current) setSubpages(list);
    } catch {
      if (mountedRef.current) setSubpages([]);
    } finally {
      if (mountedRef.current) setSubpagesLoading(false);
    }
  }, [id]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const payload = await docApi.fetchDoc(id);
      if (!mountedRef.current) return;
      applyLoaded(payload);
      try {
        setComments(await docApi.listComments(id));
      } catch {
        setComments([]);
      }
      void refreshSubpages();
    } catch (error) {
      if (!mountedRef.current) return;
      const message = error instanceof Error ? error.message : "无法打开文档";
      setLoadError(message);
      notify(message, "error");
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [id, notify, applyLoaded, refreshSubpages]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * 409 冲突处理：另一个窗口或 Agent 已写入更新内容。自动重新拉取最新文档
   * （保留画布滚动位置）、更新 revision 与保存状态，提示用户「内容已在别处
   * 更新，已加载最新版本」，并阻止用旧 revision 继续自动保存。
   */
  const handleRevisionConflict = useCallback(async (): Promise<void> => {
    conflictPendingRef.current = true;
    const scrollTop = canvasRef.current?.scrollTop ?? 0;
    try {
      const payload = await docApi.fetchDoc(id);
      if (!mountedRef.current) return;
      applyLoaded(payload);
      setSaveState("refreshed");
      notify(REVISION_CONFLICT_MESSAGE, "error");
      window.requestAnimationFrame(() => {
        if (canvasRef.current) canvasRef.current.scrollTop = scrollTop;
      });
    } catch (error) {
      // 刷新失败：保留 conflictPending，避免以旧版本无限重试保存。
      if (!mountedRef.current) return;
      setSaveState("error");
      notify(error instanceof Error ? error.message : "重新加载最新内容失败", "error");
    }
  }, [applyLoaded, id, notify]);

  // -------------------------------------------------------------------- saving
  const scheduleSave = useCallback(() => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void flushSaveRef.current();
    }, 800);
  }, []);

  const flushSave = useCallback(
    async (force = false): Promise<boolean> => {
      if (saveTimer.current) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      if (savingRef.current) {
        if (!force) return false;
        await new Promise((resolve) => window.setTimeout(resolve, 120));
        return flushSaveRef.current(true);
      }
      // 属性 PATCH 还在途时先等它完成：否则两个写会抢同一个 expectedRevision。
      if (metaSavingRef.current) await waitForWriteFlag(metaSavingRef);
      if (!dirtyRef.current) return true;
      savingRef.current = true;
      setSaveState("saving");
      const snapshot = contentRef.current;
      try {
        // 带上加载/上次保存后的版本：其它窗口已写入时服务端返回 409 而不是覆盖。
        const response = await docApi.patchDoc(id, {
          content: snapshot,
          expectedRevision: revisionRef.current,
        });
        if (!mountedRef.current) return true;
        applyRevision(revisionOf(response, revisionRef.current));
        setItem(response.item);
        setStarred(response.item.starred);
        if (contentSignature(contentRef.current) === contentSignature(snapshot)) {
          dirtyRef.current = false;
          setSaveState("saved");
        } else {
          dirtyRef.current = true;
          setSaveState("saving");
          window.setTimeout(() => void flushSaveRef.current(), 400);
        }
        return true;
      } catch (error) {
        if (!mountedRef.current) return false;
        if (isRevisionConflict(error)) {
          await handleRevisionConflict();
          return false;
        }
        if (isLockedError(error)) {
          // 文档在别处被锁定：暂停自动重试，避免每 1.2s 弹一次 403；解锁/下次编辑后恢复。
          conflictPendingRef.current = true;
          setSaveState("idle");
          notify("文档已锁定，未保存的修改已暂停；解锁后会继续保存", "error");
          return false;
        }
        setSaveState("error");
        notify(error instanceof Error ? error.message : "保存失败", "error");
        return false;
      } finally {
        savingRef.current = false;
        if (dirtyRef.current && !conflictPendingRef.current && mountedRef.current) {
          if (saveTimer.current) window.clearTimeout(saveTimer.current);
          saveTimer.current = window.setTimeout(() => void flushSaveRef.current(), 1200);
        }
      }
    },
    [applyRevision, handleRevisionConflict, id, notify],
  );
  flushSaveRef.current = flushSave;

  const flushMeta = useCallback(async () => {
    const patch = metaPatchRef.current;
    metaPatchRef.current = {};
    if (!Object.keys(patch).length) return;
    // 正文保存/上一次属性写在途时串行等待，避免同一窗口自撞 revision。
    if (savingRef.current) await waitForWriteFlag(savingRef);
    if (metaSavingRef.current) await waitForWriteFlag(metaSavingRef);
    const merged = { ...patch, ...metaPatchRef.current };
    metaPatchRef.current = {};
    if (!Object.keys(merged).length) return;
    metaSavingRef.current = true;
    try {
      const response = await docApi.patchDoc(id, { ...merged, expectedRevision: revisionRef.current });
      if (!mountedRef.current) return;
      applyRevision(revisionOf(response, revisionRef.current));
      setItem(response.item);
      setSaveState("saved");
    } catch (error) {
      if (!mountedRef.current) return;
      if (isRevisionConflict(error)) {
        await handleRevisionConflict();
        return;
      }
      setSaveState("error");
      notify(error instanceof Error ? error.message : "保存失败", "error");
    } finally {
      metaSavingRef.current = false;
    }
  }, [applyRevision, handleRevisionConflict, id, notify]);

  const queueMeta = useCallback(
    (patch: Record<string, unknown>) => {
      metaPatchRef.current = { ...metaPatchRef.current, ...patch };
      setSaveState("saving");
      if (metaTimer.current) window.clearTimeout(metaTimer.current);
      metaTimer.current = window.setTimeout(() => void flushMeta(), 600);
    },
    [flushMeta],
  );

  /**
   * 把 meta 变更同步到本地内容快照（Batch 4）：
   * 正文自动保存会把整份 content 写回服务端，如果 contentRef 里的 meta 不更新，
   * 后续正文保存会把锁定 / 图标偏好覆盖掉（例如解锁后又被旧 meta.lock 锁回去）。
   */
  const patchLocalMeta = useCallback((nextMeta: DocMeta | undefined) => {
    const updated: DocContent = { ...contentRef.current };
    if (nextMeta && Object.keys(nextMeta).length) updated.meta = nextMeta;
    else delete updated.meta;
    contentRef.current = updated;
    setContent(updated);
  }, []);

  // ----------------------------------------------------------------- history
  const pushHistory = useCallback((snapshot: DocContent, force: boolean) => {
    const now = Date.now();
    const history = historyRef.current;
    if (!force && now - history.lastAt < 600) return;
    history.past.push(cloneContent(snapshot));
    if (history.past.length > 80) history.past.shift();
    history.future = [];
    history.lastAt = now;
  }, []);

  const applyHistoryContent = useCallback(
    (next: DocContent) => {
      contentRef.current = next;
      setContent(next);
      setSyncKey((value) => value + 1);
      dirtyRef.current = true;
      setSaveState("saving");
      scheduleSave();
    },
    [scheduleSave],
  );

  const undo = useCallback(() => {
    const history = historyRef.current;
    const previous = history.past.pop();
    if (!previous) {
      notify("没有可撤销的操作", "error");
      return;
    }
    history.future.push(cloneContent(contentRef.current));
    applyHistoryContent(previous);
  }, [applyHistoryContent, notify]);

  const redo = useCallback(() => {
    const history = historyRef.current;
    const next = history.future.pop();
    if (!next) return;
    history.past.push(cloneContent(contentRef.current));
    applyHistoryContent(next);
  }, [applyHistoryContent]);

  // -------------------------------------------------------------- mutation api
  const mutateContent = useCallback(
    (updater: (draft: DocContent) => void, structural = false) => {
      // Batch 4：锁定只读态下禁止一切正文变更（渲染层已换成 StaticBlocks，这里是兜底）。
      if (locked) {
        notify("文档已锁定，正文只读；请先解锁后再修改", "error");
        return;
      }
      const previous = contentRef.current;
      const draft = cloneContent(previous);
      updater(draft);
      pushHistory(previous, structural);
      contentRef.current = draft;
      setContent(draft);
      // 用户有了新编辑：允许在下一次保存时重试（即使上次冲突刷新失败）。
      conflictPendingRef.current = false;
      // 结构性变更（拆分/转换/移动块）需要强制刷新 contentEditable 的 DOM，
      // 否则输入框里会残留旧文本；普通打字/image caption 等不打断光标。
      if (structural) setSyncKey((value) => value + 1);
      dirtyRef.current = true;
      setSaveState("saving");
      scheduleSave();
    },
    [locked, notify, pushHistory, scheduleSave],
  );

  // -------------------------------------- page tree (Batch 3) / format painter
  /** 打开子页面：先保存当前正文，再在套件内切换文档（@文档 提及同一路径）。 */
  const openSubpage = useCallback(
    (docId: string) => {
      if (docId === id) return;
      if (!onOpenDoc) {
        notify("当前环境不支持在套件内打开子页面", "error");
        return;
      }
      void flushSave(true).then(() => onOpenDoc(docId));
    },
    [flushSave, id, notify, onOpenDoc],
  );

  /**
   * 新建子页面：创建 doc 并设置 parentId；当前文档还没有 subpage_list 块时
   * 自动在末尾插入一个，然后刷新子页面列表。
   */
  const createSubpage = useCallback(async () => {
    if (creatingSubpage) return;
    setCreatingSubpage(true);
    try {
      await flushSave(true);
      const child = await docApi.createDoc({ title: "未命名子页面", parentId: id });
      const hasSubpageBlock = contentRef.current.blocks.some((block) => block.type === "subpage_list");
      if (!hasSubpageBlock) {
        const block = createBlock("subpage_list");
        mutateContent((draft) => {
          draft.blocks.push(block);
        }, true);
        await flushSave(true);
      }
      await refreshSubpages();
      notify(`已创建子页面《${child.title}》，可从子页面列表或文档首页页面树打开`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "新建子页面失败", "error");
    } finally {
      setCreatingSubpage(false);
    }
  }, [creatingSubpage, flushSave, id, mutateContent, notify, refreshSubpages]);

  // ---------------------------------------- 块多选与批量操作（Batch 9）
  //
  // 交互：Shift+点击 = 区间选择（以第一次点击的块为锚点），Ctrl/⌘+点击 = 切换，
  // Ctrl/⌘+A（非输入态）= 全选，Esc / 普通点击 = 取消；多选后块高亮（blocks.tsx 的
  // `selectedBlockIds`），底部工具条与快捷键提供批量删除 / 复制 / 剪切 / 粘贴 / 缩进 /
  // 转换。所有批量操作都只做**一次** mutateContent（一次撤销快照 + 一次自动保存），
  // 因此与撤销 / 乐观并发 / 评论锚点（按块 id 记录）天然兼容。

  /** 清空块多选并收起工具条（Esc / 普通点击 / 批量删除后调用）。 */
  const clearBlockSelection = useCallback(() => {
    blockAnchorRef.current = null;
    blockSelectionRef.current = [];
    setBlockSelection([]);
  }, []);

  /** 应用一组选中的块 id（去重、同步 ref、把焦点收到编辑器根节点）。 */
  const applyBlockSelection = useCallback((ids: string[]) => {
    const unique = [...new Set(ids)];
    blockSelectionRef.current = unique;
    setBlockSelection(unique);
    if (unique.length) {
      // 根节点捕获 keydown：多选后焦点若仍在某个 contentEditable 里，Delete/Tab 会被
      // 输入框先消费；把焦点收进根节点（tabIndex=-1，无光标）即可稳定触发批量快捷键。
      window.setTimeout(() => editorRootRef.current?.focus({ preventScroll: true }), 0);
    }
  }, []);

  /**
   * 非输入态的块级多选：只在带 Shift / Ctrl（⌘）的 mousedown 上拦截，普通点击保持
   * 原生光标定位与文本选择；表单控件 / 按钮 / 浮层菜单不参与块级多选。
   */
  const handleBlockSelectMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      // Batch 12：全屏演示时暂停一切块级选择（演示由 window 键盘监听接管）。
      // Batch 16：阅读态同样停用块级选择（正文只读渲染，没有可编辑块）。
      if (presentOpen || locked || readMode || event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.closest(".doc-menu, .office-menu, .doc-dialog, .office-modal, button, a, input, textarea, select")) {
        return;
      }
      const element = target.closest("[data-block-id]") as HTMLElement | null;
      const blockId = element?.getAttribute("data-block-id");
      if (!blockId) return;
      const shift = event.shiftKey;
      const toggle = event.metaKey || event.ctrlKey;
      if (!shift && !toggle) {
        // 普通点击退出多选模式，但不阻止浏览器原生的光标 / 文本选择行为。
        if (blockSelectionRef.current.length) clearBlockSelection();
        return;
      }
      // 修饰键点击 = 块级多选：阻止原生文本选区 / 光标定位，避免与输入态冲突。
      event.preventDefault();
      event.stopPropagation();
      if (shift) {
        const anchor = blockAnchorRef.current;
        // 第一次 Shift+点击没有锚点：以当前点击块为起点（单块选中）。
        const next = anchor ? rangeBlocks(contentRef.current.blocks, anchor, blockId) : [blockId];
        if (!anchor) blockAnchorRef.current = blockId;
        applyBlockSelection(next);
        return;
      }
      blockAnchorRef.current = blockId;
      const current = blockSelectionRef.current;
      const next = current.includes(blockId)
        ? current.filter((id) => id !== blockId)
        : [...current, blockId];
      applyBlockSelection(next);
      if (!next.length) blockAnchorRef.current = null;
    },
    [applyBlockSelection, clearBlockSelection, locked, presentOpen, readMode],
  );

  /** 批量删除：一次模型变更删除全部最外层选中块。 */
  const deleteSelectedBlocks = useCallback(() => {
    const ids = blockSelectionRef.current;
    if (!ids.length) return;
    const { next } = cutBlocksBatch(contentRef.current.blocks, ids);
    clearBlockSelection();
    mutateContent((draft) => {
      draft.blocks = next;
    }, true);
    notify(`已删除 ${ids.length} 个选中的块`);
  }, [clearBlockSelection, mutateContent, notify]);

  /** 批量复制 / 剪切：复制生成全新 id 的深拷贝，剪切保留原 id（粘贴回同一文档即原地移动）。 */
  const copySelectedBlocks = useCallback(
    (mode: "copy" | "cut") => {
      const ids = blockSelectionRef.current;
      if (!ids.length) return;
      if (mode === "copy") {
        const copied = copyBlocksBatch(contentRef.current.blocks, ids);
        if (!copied.length) return;
        const clipboard = { blocks: copied, mode } as const;
        blockClipboardRef.current = clipboard;
        setBlockClipboard(clipboard);
        notify(`已复制 ${copied.length} 个块（Ctrl/⌘+V 粘贴）`);
        return;
      }
      const { next, removed } = cutBlocksBatch(contentRef.current.blocks, ids);
      if (!removed.length) return;
      const clipboard = { blocks: removed, mode } as const;
      blockClipboardRef.current = clipboard;
      setBlockClipboard(clipboard);
      clearBlockSelection();
      mutateContent((draft) => {
        draft.blocks = next;
      }, true);
      notify(`已剪切 ${removed.length} 个块（Ctrl/⌘+V 粘贴到光标处）`);
    },
    [clearBlockSelection, mutateContent, notify],
  );

  /** 批量粘贴：插到最后一个选中块之后（无选中时插到当前光标块之后 / 文末）。 */
  const pasteClipboardBlocks = useCallback(() => {
    const clipboard = blockClipboardRef.current;
    if (!clipboard?.blocks.length) {
      notify("内部剪贴板为空：先选中块再复制或剪切", "error");
      return;
    }
    const ids = blockSelectionRef.current;
    const anchorId =
      selectedBlockIds(contentRef.current.blocks, ids).slice(-1)[0] ??
      selectionRef.current?.blockId ??
      null;
    // Batch 16：粘贴锚点在引用容器内时只接受容器支持的子块类型 + 20 个上限。
    const pasteContainer = anchorId ? quoteContainerParentOf(contentRef.current.blocks, anchorId) : undefined;
    if (pasteContainer) {
      if (!clipboard.blocks.every((block) => isQuoteContainerChildType(block.type))) {
        notify("引用容器内只支持段落、列表、待办与代码块；请粘贴到容器外", "error");
        return;
      }
      if ((pasteContainer.children?.length ?? 0) + clipboard.blocks.length > MAX_QUOTE_CONTAINER_CHILDREN) {
        notify(`引用容器最多 ${MAX_QUOTE_CONTAINER_CHILDREN} 个子块`, "error");
        return;
      }
    }
    const { blocks: next, insertedIds } = pasteBlocksBatch(
      contentRef.current.blocks,
      clipboard.blocks,
      anchorId,
    );
    if (!insertedIds.length) return;
    mutateContent((draft) => {
      draft.blocks = next;
    }, true);
    applyBlockSelection(insertedIds);
    notify(`已粘贴 ${insertedIds.length} 个块`);
  }, [applyBlockSelection, mutateContent, notify]);

  /** 批量缩进 ±1（段落 / 列表 / 待办 / 引用 / 高亮块，范围 0–8）。 */
  const indentSelectedBlocks = useCallback(
    (delta: number) => {
      const ids = blockSelectionRef.current;
      if (!ids.length || delta === 0) return;
      const next = indentBlocksBatch(contentRef.current.blocks, ids, delta);
      mutateContent((draft) => {
        draft.blocks = next;
      }, true);
      notify(delta > 0 ? `已增加缩进（${ids.length} 个块）` : `已减少缩进（${ids.length} 个块）`);
    },
    [mutateContent, notify],
  );

  /** 批量转换：正文 / 无序列表 / 待办 / 高亮块（图片 / 表格 / 分栏等结构块保持原样）。 */
  const convertSelectedBlocks = useCallback(
    (type: BlockType) => {
      const ids = blockSelectionRef.current;
      if (!ids.length) return;
      // Batch 16：引用容器内的子块批量转换也只允许容器支持的子块类型。
      if (
        !isQuoteContainerChildType(type) &&
        ids.some((id) => quoteContainerParentOf(contentRef.current.blocks, id))
      ) {
        notify("引用容器内只支持段落、列表、待办与代码块；请先在容器外转换", "error");
        return;
      }
      const next = convertBlocksBatch(contentRef.current.blocks, ids, type);
      mutateContent((draft) => {
        draft.blocks = next;
      }, true);
      notify(`已批量转换为${BLOCK_TYPE_LABEL[type] ?? type}（${ids.length} 个块）`);
    },
    [mutateContent, notify],
  );

  /** 全选块（Ctrl/⌘+A，非输入态）：按阅读顺序选中所有块。 */
  const selectAllBlocks = useCallback(() => {
    const ids = flattenBlocks(contentRef.current.blocks).map((block) => block.id);
    if (!ids.length) return;
    blockAnchorRef.current = ids[0] ?? null;
    applyBlockSelection(ids);
  }, [applyBlockSelection]);

  /** 打开 subpage_list 块显示设置弹层（Batch 9）：按齿轮按钮位置定位。 */
  const openSubpageSettings = useCallback((blockId: string, anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect();
    const x = Math.max(12, Math.min(window.innerWidth - 300, rect.left - 200));
    const y = Math.max(12, Math.min(window.innerHeight - 240, rect.bottom + 6));
    setSubpageSettings({ blockId, x, y });
  }, []);

  /** 应用子页面列表块设置（showDepth / hideEmpty）：随一次自动保存写回。 */
  const applySubpageSettings = useCallback(
    (blockId: string, patch: { showDepth?: 1 | 2; hideEmpty?: boolean }) => {
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, blockId);
        if (!location || location.block.type !== "subpage_list") return;
        location.siblings[location.index] = withSubpageSettings(location.block, patch);
      }, true);
    },
    [mutateContent],
  );

  /** 打开目录块设置弹层（Batch 10）：按齿轮 / 标题点击位置定位。 */
  const openTocSettings = useCallback((blockId: string, anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect();
    const x = Math.max(12, Math.min(window.innerWidth - 360, rect.left - 220));
    const y = Math.max(12, Math.min(window.innerHeight - 420, rect.bottom + 6));
    setTocSettings({ blockId, x, y });
  }, []);

  /** 应用目录块设置（levels / hiddenHeadings / showPageNumbers / style）：一次自动保存写回。 */
  const applyTocSettings = useCallback(
    (blockId: string, patch: TocSettingsPatch) => {
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, blockId);
        if (!location || location.block.type !== "table_of_contents") return;
        location.siblings[location.index] = withTocSettings(location.block, patch);
      }, true);
    },
    [mutateContent],
  );

  /** 计算当前正文的智能排版预览（不写库；trimTables 默认关闭避免误删表格留白）。 */
  const openSmartFormat = useCallback(() => {
    const plan = planSmartFormat(contentRef.current.blocks, { trimTables: false });
    setSmartFormat({ plan, trimTables: false, applied: false });
  }, []);

  /** 切换「同时裁剪表格空行空列」后重新预演（仅在应用前可用）。 */
  const toggleSmartFormatTables = useCallback((trimTables: boolean) => {
    setSmartFormat((state) => {
      if (!state || state.applied) return state;
      return { plan: planSmartFormat(contentRef.current.blocks, { trimTables }), trimTables, applied: false };
    });
  }, []);

  /** 应用排版：一次 mutateContent（一次撤销快照 + 一次 800ms 自动 PATCH）。 */
  const applySmartFormat = useCallback(() => {
    const state = smartFormat;
    if (!state || state.applied) return;
    if (!state.plan.changes.length) {
      notify("文档已经很整洁，没有需要整理的内容");
      return;
    }
    const nextBlocks = state.plan.blocks;
    mutateContent((draft) => {
      draft.blocks = nextBlocks;
    }, true);
    setSmartFormat({ ...state, applied: true });
    const total =
      state.plan.stats.emptyParagraphs +
      state.plan.stats.emptyHeadings +
      state.plan.stats.spaces +
      state.plan.stats.listItems +
      state.plan.stats.emptyContainers +
      state.plan.stats.tableRows +
      state.plan.stats.tableColumns;
    notify(`已应用智能排版，共处理 ${total} 项（可撤销）`);
  }, [mutateContent, notify, smartFormat]);

  /** 撤销本次排版：应用时由 mutateContent 保存了撤销快照，这里走同一条撤销链路。 */
  const undoSmartFormat = useCallback(() => {
    undo();
    setSmartFormat(null);
    notify("已撤销本次智能排版");
  }, [notify, undo]);

  // 文档锁定后块多选失效（渲染层已换成只读块），清空选中避免工具条悬空。
  useEffect(() => {
    if (locked && blockSelectionRef.current.length) {
      blockAnchorRef.current = null;
      blockSelectionRef.current = [];
      setBlockSelection([]);
    }
  }, [locked]);

  /** 点格式刷：第一次复制当前选区所在块（+ 所选 span 的 marks），再次点击取消。 */
  const toggleFormatPainter = useCallback(() => {
    if (formatPainter) {
      setFormatPainter(null);
      notify("已取消格式刷");
      return;
    }
    const current = selectionRef.current;
    const source = current ? blockById(contentRef.current.blocks, current.blockId) : undefined;
    if (!current || !source) {
      notify("先选中要复制格式的文字，再点格式刷", "error");
      return;
    }
    setFormatPainter(captureFormat(source, source.spans, { start: current.start, end: current.end }));
    notify("已复制格式：点击目标块应用，Esc 或再次点击格式刷取消");
  }, [formatPainter, notify]);

  /** 把格式刷快照应用到目标块（行内 marks 应用到选区；无选区时应用到整块文本）。 */
  const applyFormatPainter = useCallback(
    (blockId: string) => {
      const snapshot = formatPainter;
      if (!snapshot) return;
      const current = selectionRef.current;
      const inlineSelection =
        current && current.blockId === blockId && current.start !== current.end
          ? { start: current.start, end: current.end }
          : undefined;
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, blockId);
        if (!location) return;
        Object.assign(location.block, applyBlockFormat(location.block, snapshot.block));
        if (location.block.spans?.length) {
          location.block.spans = applyInlineMarks(location.block.spans, snapshot.inline ?? {}, inlineSelection);
        }
      }, true);
    },
    [formatPainter, mutateContent],
  );

  const handleFormatPainterClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!formatPainter || locked) return;
      const element = (event.target as HTMLElement | null)?.closest?.("[data-block-id]") as HTMLElement | null;
      const blockId = element?.getAttribute("data-block-id");
      if (!blockId) return;
      applyFormatPainter(blockId);
    },
    [applyFormatPainter, formatPainter, locked],
  );

  const findBlock = useCallback((blockId: string) => findBlockLocation(contentRef.current.blocks, blockId), []);

  const focusBlock = useCallback((blockId: string, position: "start" | "end" | number = "start") => {
    setFocusRequest({ blockId, position, nonce: Date.now() + Math.random() });
    window.setTimeout(() => {
      const element = document.querySelector<HTMLElement>(`[data-block-id="${blockId}"]`);
      element?.scrollIntoView({ block: "nearest" });
    }, 0);
  }, []);

  const focusBlockTarget = useCallback(
    (blockId: string, position: "start" | "end" | number = "start") => {
      if (editorHandles.current.has(blockId)) {
        focusBlock(blockId, position);
        return;
      }
      const element = document.querySelector<HTMLElement>(`[data-block-id="${blockId}"]`);
      element?.scrollIntoView({ block: "nearest" });
      const field = element?.querySelector<HTMLElement>("textarea, input, [contenteditable='true']");
      field?.focus();
    },
    [focusBlock],
  );

  /** 大纲/评论定位：把目标块滚动到画布可视区域顶部附近（不抢输入焦点）。 */
  const scrollToBlock = useCallback((blockId: string) => {
    const element = document.querySelector<HTMLElement>(`.doc-editor [data-block-id="${blockId}"]`);
    element?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const registerEditor = useCallback((blockId: string, handle: InlineEditorHandle | null) => {
    if (handle) editorHandles.current.set(blockId, handle);
    else editorHandles.current.delete(blockId);
  }, []);

  const changeBlock = useCallback(
    (blockId: string, patch: Partial<DocBlock>) => {
      mutateContent((draft) => {
        const block = blockById(draft.blocks, blockId);
        if (block) Object.assign(block, patch);
      });
    },
    [mutateContent],
  );

  // 附件上传 / 内嵌弹窗的触发函数先定义：convertBlockLocal 等会引用它们。
  const promptFile = useCallback((blockId: string) => {
    pendingFileBlockRef.current = blockId;
    fileInputRef.current?.click();
  }, []);

  const promptEmbed = useCallback((blockId: string) => {
    const existing = blockById(contentRef.current.blocks, blockId);
    setEmbedDialog({
      blockId,
      url: existing?.url ?? "https://",
      title: existing?.title ?? "",
      kind: existing?.kind === "video" ? "video" : "web",
    });
  }, []);

  /** 分栏块操作：新增/删除/切换栏数 + 宽度比例（columns 与 widthRatios 同一次变更写回）。 */
  const changeColumns = useCallback(
    (blockId: string, updater: (columns: DocBlock[][]) => DocBlock[][], widthRatios?: number[] | null) => {
      mutateContent((draft) => {
        const block = blockById(draft.blocks, blockId);
        if (!block || block.type !== "columns") return;
        const next = updater((block.columns ?? []).map((column) => column.map((child) => child)));
        if (!next.length) return;
        block.columns = next;
        if (widthRatios && widthRatios.length === next.length) {
          block.widthRatios = [...widthRatios];
        } else if (widthRatios === null) {
          delete block.widthRatios;
        } else if (block.widthRatios && block.widthRatios.length !== next.length) {
          // 栏数变化但没显式给比例：截断/补齐后重新归一化，保证本地渲染与服务端一致。
          const ratios = [...block.widthRatios];
          while (ratios.length < next.length) ratios.push(1);
          block.widthRatios = normalizeColumnRatios(ratios.slice(0, next.length), next.length);
        }
      }, true);
    },
    [mutateContent],
  );

  const convertBlockLocal = useCallback(
    (blockId: string, type: BlockType, level?: number) => {
      // Batch 16：引用容器内只允许段落 / 列表 / 待办 / 代码块，菜单转换会被拒绝并提示。
      const container = quoteContainerParentOf(contentRef.current.blocks, blockId);
      if (container && !isQuoteContainerChildType(type)) {
        notify("引用容器内只支持段落、列表、待办与代码块；请先在容器外转换", "error");
        return;
      }
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, blockId);
        if (!location) return;
        const next = convertBlock(location.block, type);
        if (type === "heading" && level) next.level = level;
        location.siblings[location.index] = next;
      }, true);
      if (type === "file") {
        window.setTimeout(() => promptFile(blockId), 0);
        return;
      }
      if (type === "embed") {
        window.setTimeout(() => promptEmbed(blockId), 0);
        return;
      }
      window.setTimeout(() => focusBlockTarget(blockId, "start"), 0);
    },
    [mutateContent, focusBlockTarget, promptFile, promptEmbed, notify],
  );

  /** 引用容器样式切换（Batch 16）：default 不写回字段，其余写 style。 */
  const changeQuoteContainerStyle = useCallback(
    (blockId: string, style: QuoteContainerStyle) => {
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, blockId);
        if (!location || location.block.type !== "quote_container") return;
        location.siblings[location.index] = withQuoteContainerStyle(location.block, style);
      }, true);
    },
    [mutateContent],
  );

  const insertBlockAfterLocal = useCallback(
    (blockId: string, block: DocBlock, focus = true) => {
      mutateContent((draft) => {
        if (!blockId) draft.blocks.push(block);
        else insertBlockAfter(draft.blocks, blockId, block);
      }, true);
      if (focus) window.setTimeout(() => focusBlockTarget(block.id, "start"), 0);
    },
    [mutateContent, focusBlockTarget],
  );

  const removeBlockLocal = useCallback(
    (blockId: string) => {
      mutateContent((draft) => {
        removeBlockFromTree(draft.blocks, blockId);
      }, true);
    },
    [mutateContent],
  );

  // ------------------------------------------------------- selection tracking
  useEffect(() => {
    const handler = () => {
      const domSel = window.getSelection();
      const active = document.activeElement as HTMLElement | null;
      const element =
        active?.closest?.("[data-inline-block]") ??
        ((domSel?.anchorNode as HTMLElement | null)?.parentElement?.closest("[data-inline-block]") ?? null);
      if (!element) {
        setSelection(null);
        setSelectionBubblePos(null);
        return;
      }
      const blockId = element.getAttribute("data-inline-block");
      if (!blockId) return;
      const handle = editorHandles.current.get(blockId);
      const offsets = handle?.getOffsets() ?? { start: 0, end: 0 };
      setSelection({ blockId, start: offsets.start, end: offsets.end });
      if (offsets.start !== offsets.end && domSel && domSel.rangeCount > 0 && !domSel.isCollapsed) {
        const rect = domSel.getRangeAt(0).getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          const bubbleWidth = 460;
          const x = Math.max(12, Math.min(window.innerWidth - bubbleWidth - 12, rect.left + rect.width / 2 - bubbleWidth / 2));
          const y = rect.top > 72 ? rect.top - 46 : rect.bottom + 8;
          setSelectionBubblePos({ x, y });
        } else {
          setSelectionBubblePos(null);
        }
      } else {
        setSelectionBubblePos(null);
      }
    };
    document.addEventListener("selectionchange", handler);
    return () => document.removeEventListener("selectionchange", handler);
  }, []);

  const activeBlock = useMemo(
    () => (selection ? blockById(content.blocks, selection.blockId) : undefined),
    [content, selection],
  );
  const activeMarks = useMemo(() => marksAt(activeBlock?.spans, selection?.start ?? 0), [activeBlock, selection]);

  const commentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const comment of flattenComments(comments)) {
      if (comment.resolved || !comment.blockId) continue;
      counts.set(comment.blockId, (counts.get(comment.blockId) ?? 0) + 1);
    }
    return counts;
  }, [comments]);

  /** 图片区域评论标记（Batch 6）：blockId → 编号标记（1..n，含已解决），供图片块渲染。 */
  const imagePinMap = useMemo(() => imageCommentPins(comments), [comments]);

  const stats = useMemo(() => contentStats(content), [content]);
  const tocEntries = useMemo(() => buildTocEntries(content), [content]);
  /**
   * Batch 9：因「没有子页面时隐藏」而未渲染的 subpage_list 块。块本身被隐藏后没有齿轮按钮，
   * 因此在画布底部给一个「恢复」入口，避免 hideEmpty 设置无法在 UI 里改回来。
   */
  const hiddenSubpageBlocks = useMemo(
    () =>
      subpages.length
        ? []
        : flattenBlocks(content.blocks).filter(
            (block) => block.type === "subpage_list" && subpageHideEmptyOf(block),
          ),
    [content.blocks, subpages.length],
  );
  const page = useMemo(() => resolveDocPage(content.page), [content.page]);
  // Batch 15：页眉 / 页脚 / 页码以 pageSetup 为准（旧文档回退 page.header/footer）。
  const pageSetup = useMemo(() => effectivePageSetup(content), [content.page, content.pageSetup]);
  // 页眉 / 页脚：屏幕编辑态不显示，只出现在打印与导出（变量在打印时替换）。
  const printHeaderText = pageSetup.headerText ? replacePageVars(pageSetup.headerText, { title: title || "未命名文档" }) : "";
  const printFooterText = pageSetup.footerText ? replacePageVars(pageSetup.footerText, { title: title || "未命名文档" }) : "";
  const printSetupCss = useMemo(() => pageSetupPrintCss(pageSetup), [pageSetup]);
  const canFormat = Boolean(selection && editorHandles.current.has(selection.blockId));
  /** 当前查找条命中列表（查找条关闭时始终为空，避免空跑）。 */
  const findMatchesList = useMemo(
    () => (findOpen && findQuery.trim() ? findMatches(content, findQuery) : []),
    [content, findOpen, findQuery],
  );
  const activeFindMatch = findMatchesList.length ? findMatchesList[Math.min(findIndex, findMatchesList.length - 1)] : undefined;

  /** 页面设置：写回 content.page（随正文一起自动保存；PATCH 文档接口也支持 page 字段）。 */
  const changePage = useCallback(
    (patch: Partial<DocPage>) => {
      mutateContent((draft) => {
        draft.page = { ...resolveDocPage(draft.page), ...patch };
      });
    },
    [mutateContent],
  );

  /**
   * 页眉 / 页脚 / 页码（Batch 15）：写回 content.pageSetup，随正文 800ms 自动保存
   * （PATCH 带 expectedRevision）。以当前生效值（含旧 page.header/footer 回退）为基线
   * 全量写回，旧文档第一次编辑即完成迁移；清空全部字段时保留页码开关（true），
   * 避免 pageSetup 被删后旧 page.header/footer 又「复活」。
   */
  const changePageSetup = useCallback(
    (patch: Partial<DocPageSetup>) => {
      mutateContent((draft) => {
        const current = effectivePageSetup(draft);
        const merged = normalizePageSetup({ ...current, ...patch });
        draft.pageSetup = merged ?? { showPageNumbers: current.showPageNumbers };
      });
    },
    [mutateContent],
  );

  /** 标题折叠（Batch 15，会话级）：只切换本地集合，不触发内容变更 / 自动保存。 */
  const toggleHeadingFold = useCallback((blockId: string) => {
    setFoldedHeadingIds((prev) => {
      const next = new Set(prev);
      if (next.has(blockId)) next.delete(blockId);
      else next.add(blockId);
      return next;
    });
  }, []);

  // ----------------------------------------- 阅读态（只读预览，Batch 16）
  /** 把阅读态同步进 URL 查询串（`?read=1` 保留 / 去参数），不触发路由 hash 变化。 */
  const syncReadModeUrl = useCallback((next: boolean) => {
    if (typeof window === "undefined") return;
    const href = readModeHref(window.location.href, next);
    if (href && href !== window.location.href) {
      window.history.replaceState(null, "", href);
    }
  }, []);

  /**
   * 切换阅读态：纯前端动作，不写库、不发 PATCH。
   * - 进入：关闭评论 / 版本 / 查找 / 菜单等编辑态浮层（目录保留），提示当前为只读预览；
   * - 退出：移除 URL 参数，恢复编辑工具条与保存；
   * - 锁定文档进入阅读态时自动提示「无权限编辑 / 只读」。
   */
  const toggleReadMode = useCallback(
    (explicit?: boolean) => {
      const target = nextReadMode(readModeRef.current, explicit);
      if (target === readModeRef.current) return;
      setReadMode(target);
      readModeRef.current = target;
      syncReadModeUrl(target);
      if (target) {
        setPanel((current) => (current === "comments" || current === "versions" ? null : current));
        setFormatPainter(null);
        clearBlockSelection();
        setFindOpen(false);
        setExportMenu(false);
        setPageMenu(false);
        setShortcutsOpen(false);
        setAiOpen(false);
        setAskOpen(false);
        setSlash(null);
        setAddMenu(null);
        setBlockMenu(null);
        notify(lockedRef.current ? readModeNotice(true) : "已进入阅读态（只读预览）");
      } else {
        notify("已返回编辑态");
      }
    },
    [clearBlockSelection, notify, syncReadModeUrl],
  );

  /** 阅读态 Esc 退出：window 捕获层监听，焦点不在编辑器根节点也能生效（演示 / 弹层优先）。 */
  useEffect(() => {
    if (!readMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || presentOpen) return;
      event.preventDefault();
      toggleReadMode(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [presentOpen, readMode, toggleReadMode]);

  /** 阅读态点击评论标记：只提示，不打开可写评论输入框（标记只读展示）。 */
  const readModeCommentOpen = useCallback(() => {
    notify(READ_MODE_COMMENT_NOTICE);
  }, [notify]);

  /** 阅读态徽标 / 提示（锁定文档显示「只读」+ 无权限编辑提示）。 */
  const readBadge = readModeBadge(locked);
  const readNotice = readModeNotice(locked);

  const applyFormat = useCallback(
    (mark: InlineFormat) => {
      const current = selectionRef.current;
      if (!current) {
        notify("先选中要设置格式的文字", "error");
        return;
      }
      const handle = editorHandles.current.get(current.blockId);
      if (!handle) return;
      handle.format(mark);
    },
    [notify],
  );

  // -------------------------------------------------------------- text updates
  const changeSpans = useCallback(
    (blockId: string, spans: InlineSpan[]) => {
      const current = blockById(contentRef.current.blocks, blockId);
      if (!current) return;
      const text = textOfSpans(spans);
      if (current.type === "paragraph") {
        const shortcut = detectShortcut(text);
        // Batch 16：引用容器内只把 Markdown 快捷输入转换为列表 / 待办 / 代码；标题、引用、
        // 分割线等不被允许，按普通文本保留（避免生成会被服务端规范化丢弃的子块）。
        const shortcutAllowed =
          !shortcut ||
          !quoteContainerParentOf(contentRef.current.blocks, blockId) ||
          shortcut.kind === "bulleted_list" ||
          shortcut.kind === "numbered_list" ||
          shortcut.kind === "todo" ||
          shortcut.kind === "code";
        if (shortcut && shortcutAllowed) {
          if (shortcut.kind === "heading") {
            const [, remainder] = splitSpans(spans, shortcut.length);
            mutateContent((draft) => {
              const location = findBlockLocation(draft.blocks, blockId);
              if (!location) return;
              const next = convertBlock(location.block, "heading");
              next.level = shortcut.level;
              next.spans = remainder;
              location.siblings[location.index] = next;
            }, true);
            // The block keeps its identity, so React would not rewrite the
            // focused contentEditable; drop the shortcut characters explicitly.
            editorHandles.current.get(blockId)?.forceSync(remainder);
            window.setTimeout(() => focusBlockTarget(blockId, "start"), 0);
            return;
          }
          if (shortcut.kind === "bulleted_list" || shortcut.kind === "numbered_list" || shortcut.kind === "quote" || shortcut.kind === "todo") {
            const [, remainder] = splitSpans(spans, shortcut.length);
            mutateContent((draft) => {
              const location = findBlockLocation(draft.blocks, blockId);
              if (!location) return;
              const next = convertBlock(location.block, shortcut.kind);
              if (shortcut.kind === "todo") next.checked = shortcut.checked === true;
              next.spans = remainder;
              location.siblings[location.index] = next;
            }, true);
            editorHandles.current.get(blockId)?.forceSync(remainder);
            window.setTimeout(() => focusBlockTarget(blockId, "start"), 0);
            return;
          }
          if (shortcut.kind === "code") {
            mutateContent((draft) => {
              const location = findBlockLocation(draft.blocks, blockId);
              if (!location) return;
              const next = convertBlock(location.block, "code");
              if (shortcut.language) next.language = shortcut.language;
              next.text = shortcut.language === "mermaid" ? MERMAID_TEMPLATES.flowchart.code : "";
              next.spans = undefined;
              location.siblings[location.index] = next;
            }, true);
            editorHandles.current.get(blockId)?.forceSync([]);
            window.setTimeout(() => focusBlockTarget(blockId, "start"), 0);
            return;
          }
          if (shortcut.kind === "equation") {
            mutateContent((draft) => {
              const location = findBlockLocation(draft.blocks, blockId);
              if (!location) return;
              const next = convertBlock(location.block, "equation");
              next.spans = undefined;
              location.siblings[location.index] = next;
            }, true);
            editorHandles.current.get(blockId)?.forceSync([]);
            window.setTimeout(() => setEquationDialog({ mode: "block", blockId, latex: "" }), 0);
            return;
          }
          if (shortcut.kind === "divider") {
            let nextParagraphId = "";
            mutateContent((draft) => {
              const location = findBlockLocation(draft.blocks, blockId);
              if (!location) return;
              const divider = createBlock("divider");
              const paragraph = createBlock("paragraph");
              nextParagraphId = paragraph.id;
              location.siblings.splice(location.index, 1, divider, paragraph);
            }, true);
            if (nextParagraphId) {
              window.setTimeout(() => focusBlockTarget(nextParagraphId, "start"), 0);
            }
            return;
          }
        }
      }
      const inlineMd = detectInlineMarkdown(spans);
      if (inlineMd) {
        mutateContent((draft) => {
          const location = findBlockLocation(draft.blocks, blockId);
          if (location) {
            location.block.spans = inlineMd.spans.filter(
              (span) => span.text.length > 0 || span.equation || span.mention || span.footnote || span.reminder,
            );
          }
        }, true);
        const handle = editorHandles.current.get(blockId);
        handle?.forceSync(inlineMd.spans);
        window.setTimeout(() => handle?.focusAt(inlineMd.caret), 0);
        return;
      }
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, blockId);
        if (location) {
          location.block.spans = spans.filter(
            (span) => span.text.length > 0 || span.equation || span.mention || span.footnote || span.reminder,
          );
        }
      });
    },
    [mutateContent, focusBlockTarget],
  );

  const slashOptions = useMemo(() => {
    const query = slash?.query.trim().toLowerCase() ?? "";
    const options: Array<{
      group: string;
      type: BlockType;
      level?: number;
      label: string;
      icon: string;
      hint: string;
      special?: "footnote" | "reminder" | "mermaid-flowchart" | "mermaid-mindmap" | "mermaid-sequence";
    }> = [];
    const push = (
      type: BlockType,
      label: string,
      icon: string,
      hint: string,
      group: string,
      level?: number,
      special?: "footnote" | "reminder" | "mermaid-flowchart" | "mermaid-mindmap" | "mermaid-sequence",
    ) => {
      if (!query || `${label} ${type} ${hint} ${special ?? ""}`.toLowerCase().includes(query)) {
        options.push({ group, type, level, label, icon, hint, special });
      }
    };
    push("paragraph", "正文", "¶", "普通段落", "文本与标题");
    HEADING_LEVELS.forEach((level) => push("heading", `标题 ${level}`, `H${level}`, `第 ${level} 级标题`, "文本与标题", level));
    push("bulleted_list", "无序列表", "•", "项目符号列表", "列表与待办");
    push("numbered_list", "有序列表", "1.", "数字编号列表", "列表与待办");
    push("todo", "待办事项", "☑", "可勾选的任务清单", "列表与待办");
    push("callout", "高亮块", "💡", "14 色主题高亮提示框（可换图标）", "高亮与容器");
    push("quote", "引用", "❝", "单段引用", "高亮与容器");
    push("quote_container", "引用容器", "❞", "多段落引用容器（可切换提示/警告/要点）", "高亮与容器");
    push("toggle", "折叠块", "▸", "可折叠展开的内容组", "高亮与容器");
    push("code", "流程图", "⬡", "本地 Mermaid 流程图（支持实时预览）", "媒体与图表", undefined, "mermaid-flowchart");
    push("code", "思维导图", "🌿", "本地 Mermaid 思维导图", "媒体与图表", undefined, "mermaid-mindmap");
    push("code", "时序图", "⇄", "本地 Mermaid 时序交互图", "媒体与图表", undefined, "mermaid-sequence");
    push("table", "表格", "▦", "支持多行单元格、合并、底色与拖拽列宽", "媒体与图表");
    push("code", "代码块", "</>", "14 种语法高亮代码块", "媒体与图表");
    push("equation", "公式", "Σ", "LaTeX 数学公式块（KaTeX 渲染）", "媒体与图表");
    push("image", "图片", "🖼", "上传本地图片、截图粘贴或 URL", "媒体与图表");
    push("file", "附件", "📎", "上传文件（pdf/docx/xlsx/zip/txt/图片）", "媒体与图表");
    push("embed", "视频 / 网页", "🎬", "内嵌 B 站/YouTube 或任意 http(s) 网页", "媒体与图表");
    push("bookmark", "书签", "🔖", "网址书签卡片", "媒体与图表");
    push("columns", "分栏", "▥", "并排 2-5 栏，支持比例预设", "布局与导航");
    push("table_of_contents", "目录", "≡", "根据标题自动生成可跳转目录", "布局与导航");
    push("subpage_list", "子页面列表", "🗂", "列出当前文档的子页面", "布局与导航");
    push("divider", "分割线", "—", "水平分隔线", "布局与导航");
    push("paragraph", "脚注", "¹", "在光标处插入自动编号脚注", "行内组件", undefined, "footnote");
    push("paragraph", "提醒", "⏰", "插入带日期时间的提醒胶囊", "行内组件", undefined, "reminder");
    return options;
  }, [slash]);

  const slashOptionsRef = useRef(slashOptions);
  slashOptionsRef.current = slashOptions;

  useEffect(() => {
    setSlashIndex(0);
  }, [slash?.query, slash?.blockId]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionMenu?.query, mentionMenu?.blockId]);
  // --------------------------------------------------------------- keyboard
  const splitBlock = useCallback(
    (block: DocBlock, offset: number) => {
      const spans = block.spans ?? [];
      const total = textOfSpans(spans).length;
      if ((block.type === "bulleted_list" || block.type === "numbered_list" || block.type === "todo" || block.type === "quote" || block.type === "callout") && total === 0) {
        convertBlockLocal(block.id, "paragraph");
        return;
      }
      if (block.type === "toggle") {
        const paragraph = createBlock("paragraph");
        insertBlockAfterLocal(block.id, paragraph);
        return;
      }
      const [left, right] = splitSpans(spans, offset);
      const nextType: BlockType =
        block.type === "bulleted_list" || block.type === "numbered_list" || block.type === "todo" ? block.type : "paragraph";
      const nextBlock = createBlock(nextType, { spans: right });
      if (block.type === "todo") nextBlock.checked = false;
      if (block.type === "bulleted_list" || block.type === "numbered_list" || block.type === "todo") {
        nextBlock.indent = block.indent;
      }
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, block.id);
        if (!location) return;
        location.block.spans = left;
        location.siblings.splice(location.index + 1, 0, nextBlock);
      }, true);
      window.setTimeout(() => focusBlockTarget(nextBlock.id, "start"), 0);
    },
    [convertBlockLocal, insertBlockAfterLocal, mutateContent, focusBlockTarget],
  );

  const backspaceAtStart = useCallback(
    (block: DocBlock) => {
      const location = findBlock(block.id);
      if (!location) return;
      const indent = block.indent ?? 0;
      if (indent > 0) {
        changeBlock(block.id, { indent: indent - 1 });
        return;
      }
      if (isInlineBlock(block) && block.type !== "paragraph") {
        convertBlockLocal(block.id, "paragraph");
        return;
      }
      const previous = location.siblings[location.index - 1];
      if (!previous) {
        const parent = location.parent;
        if (parent?.type === "quote_container") {
          // Batch 16：容器第一个子块的行首 Backspace → 拆掉容器（子块提升到容器原位置），
          // 文字全部保留；随后聚焦当前子块开头继续编辑。
          mutateContent((draft) => {
            const containerLocation = findBlockLocation(draft.blocks, parent.id);
            if (!containerLocation) return;
            const children = containerLocation.block.children ?? [];
            containerLocation.siblings.splice(containerLocation.index, 1, ...children);
          }, true);
          window.setTimeout(() => focusBlockTarget(block.id, "start"), 0);
          return;
        }
        if (parent) {
          // 折叠块的第一个子块：删掉后回到父块摘要末尾。
          mutateContent((draft) => {
            removeBlockFromTree(draft.blocks, block.id);
          }, true);
          window.setTimeout(() => focusBlockTarget(parent.id, "end"), 0);
        }
        return;
      }
      if (isInlineBlock(previous)) {
        mutateContent((draft) => {
          const currentLocation = findBlockLocation(draft.blocks, block.id);
          const previousLocation = findBlockLocation(draft.blocks, previous.id);
          if (!currentLocation || !previousLocation) return;
          previousLocation.block.spans = [...(previousLocation.block.spans ?? []), ...(block.spans ?? [])];
          currentLocation.siblings.splice(currentLocation.index, 1);
        }, true);
        window.setTimeout(() => focusBlockTarget(previous.id, "end"), 0);
        return;
      }
      mutateContent((draft) => {
        removeBlockFromTree(draft.blocks, block.id);
      }, true);
      window.setTimeout(() => focusBlockTarget(previous.id, "start"), 0);
    },
    [changeBlock, convertBlockLocal, findBlock, focusBlockTarget, mutateContent],
  );

  const navigateAdjacent = useCallback(
    (blockId: string, direction: -1 | 1, position: "start" | "end") => {
      const flat = flattenBlocks(contentRef.current.blocks).filter(
        (entry) => isInlineBlock(entry) || entry.type === "code" || entry.type === "table" || entry.type === "image",
      );
      const index = flat.findIndex((entry) => entry.id === blockId);
      if (index < 0) return false;
      let cursor = index + direction;
      while (cursor >= 0 && cursor < flat.length) {
        const target = flat[cursor];
        if (isInlineBlock(target) || target.type === "code" || target.type === "table") {
          focusBlockTarget(target.id, position);
          return true;
        }
        cursor += direction;
      }
      return false;
    },
    [focusBlockTarget],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>, block: DocBlock, offsets: { start: number; end: number }): boolean => {
      const key = event.key;
      if (key === "Escape") {
        setSlash(null);
        setMentionMenu(null);
        setColorMenu(null);
        setAddMenu(null);
        setBlockMenu(null);
        return false;
      }
      // 斜杠菜单打开时：方向键上下移动高亮，Enter/Tab 直接应用选中项（不拆分段落！）
      if (slashRef.current && slashRef.current.blockId === block.id) {
        const list = slashOptionsRef.current;
        if (list.length > 0) {
          if (key === "ArrowDown") {
            event.preventDefault();
            setSlashIndex((i) => (i + 1) % list.length);
            return true;
          }
          if (key === "ArrowUp") {
            event.preventDefault();
            setSlashIndex((i) => (i - 1 + list.length) % list.length);
            return true;
          }
          if ((key === "Enter" || key === "Tab") && !event.shiftKey) {
            event.preventDefault();
            const picked = list[Math.min(slashIndexRef.current, list.length - 1)];
            if (picked) applySlashOptionRef.current(picked.type, picked.level, picked.special, slashRef.current);
            return true;
          }
        }
      }
      // @ 提及菜单打开时：方向键与回车选择
      if (mentionMenuRef.current && mentionMenuRef.current.blockId === block.id) {
        const docs = mentionDocs
          .filter((doc) => doc.id !== id)
          .filter(
            (doc) =>
              !mentionMenuRef.current!.query.trim() ||
              doc.title.toLowerCase().includes(mentionMenuRef.current!.query.trim().toLowerCase()),
          )
          .slice(0, 8);
        const totalItems = 2 + docs.length; // 0: 提醒, 1: 当前用户, 2..: 文档
        if (key === "ArrowDown") {
          event.preventDefault();
          setMentionIndex((i) => (i + 1) % totalItems);
          return true;
        }
        if (key === "ArrowUp") {
          event.preventDefault();
          setMentionIndex((i) => (i - 1 + totalItems) % totalItems);
          return true;
        }
        if (key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          const idx = Math.min(mentionIndexRef.current, totalItems - 1);
          if (idx === 0) {
            const m = mentionMenuRef.current;
            setMentionMenu(null);
            setReminderDialog({ mode: "insert", blockId: m.blockId, start: m.start, end: m.end });
          } else if (idx === 1) {
            insertMentionRef.current({ kind: "user", name: getCurrentUser() ?? "本地用户" });
          } else {
            const doc = docs[idx - 2];
            if (doc) insertMentionRef.current({ kind: "doc", id: doc.id, title: doc.title || "未命名文档" });
          }
          return true;
        }
      }
      if (key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        setSlash(null);
        splitBlock(block, offsets.start);
        return true;
      }
      if (key === "Backspace" && offsets.start === 0 && offsets.end === 0) {
        event.preventDefault();
        backspaceAtStart(block);
        return true;
      }
      if (key === "Tab") {
        event.preventDefault();
        const indent = block.indent ?? 0;
        changeBlock(block.id, { indent: Math.max(0, Math.min(8, indent + (event.shiftKey ? -1 : 1))) });
        return true;
      }
      if (key === "ArrowUp" && offsets.start === 0) {
        return navigateAdjacent(block.id, -1, "end");
      }
      if (key === "ArrowDown" && offsets.start === plainBlockText(block).length) {
        return navigateAdjacent(block.id, 1, "start");
      }
      if (key === "ArrowLeft" && offsets.start === 0 && offsets.end === 0) {
        return navigateAdjacent(block.id, -1, "end");
      }
      if (key === "ArrowRight" && offsets.start === plainBlockText(block).length) {
        return navigateAdjacent(block.id, 1, "start");
      }
      return false;
    },
    [backspaceAtStart, changeBlock, id, mentionDocs, navigateAdjacent, splitBlock],
  );

  const pasteText = useCallback(
    (block: DocBlock, text: string, offsets: { start: number; end: number }): boolean => {
      const lines = text.replace(/\r\n/g, "\n").split("\n").filter((line, index, all) => line.trim() || (index > 0 && index < all.length - 1));
      if (!lines.length) return true;
      const [left, right] = splitSpans(block.spans ?? [], offsets.start);
      const current: InlineSpan[] = [...left, { text: lines[0] }, ...(lines.length === 1 ? right : [])];
      const created = lines.slice(1).map((line, idx, rest) =>
        createBlock("paragraph", {
          spans: idx === rest.length - 1 ? [{ text: line }, ...right] : [{ text: line }],
        }),
      );
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, block.id);
        if (!location) return;
        location.block.spans = current;
        if (created.length) location.siblings.splice(location.index + 1, 0, ...created);
      }, true);
      const targetId = created.length ? created[created.length - 1].id : block.id;
      window.setTimeout(() => focusBlockTarget(targetId, "end"), 0);
      return true;
    },
    [mutateContent, focusBlockTarget],
  );

  /** 剪贴板粘贴或拖入图片文件：上传后在目标块下方直接插入图片块。 */
  const pasteImageFile = useCallback(
    async (afterBlockId: string, file: File) => {
      if (locked || readMode) return;
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
          reader.onerror = () => reject(reader.error ?? new Error("读取图片失败"));
          reader.readAsDataURL(file);
        });
        if (!dataUrl) throw new Error("图片内容为空");
        const uploaded = await docApi.uploadImage(file.name || "pasted-image.png", dataUrl);
        const imgBlock = createBlock("image", {
          src: uploaded.url,
          alt: file.name ? file.name.replace(/\.[a-z0-9]+$/i, "") : "粘贴图片",
        });
        insertBlockAfterLocal(afterBlockId, imgBlock, false);
        notify("已上传并插入图片");
      } catch (error) {
        notify(error instanceof Error ? error.message : "粘贴图片上传失败", "error");
      }
    },
    [insertBlockAfterLocal, locked, notify, readMode],
  );

  // ------------------------------------------------------------- menus & ops
  const openAddMenu = useCallback((blockId: string, anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect();
    const position = clampMenu(rect.left, rect.bottom + 6);
    setAddQuery("");
    setAddMenu({ blockId, ...position });
    setBlockMenu(null);
    setSlash(null);
  }, []);

  const openBlockMenu = useCallback((blockId: string, anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect();
    const position = clampMenu(rect.left + 20, rect.bottom + 4);
    setBlockMenu({ blockId, ...position });
    setAddMenu(null);
    setSlash(null);
  }, []);

  const handleSlash = useCallback((blockId: string, trigger: SlashTrigger | null) => {
    if (!trigger) {
      setSlash(null);
      return;
    }
    const block = blockById(contentRef.current.blocks, blockId);
    if (!block || !isInlineBlock(block)) {
      setSlash(null);
      return;
    }
    const next = clampMenu(trigger.x, trigger.y);
    setSlash({
      blockId,
      query: trigger.query,
      start: trigger.start,
      end: trigger.end,
      ...next,
    });
  }, []);

  const applySlashOption = useCallback(
    (
      type: BlockType,
      level?: number,
      special?: "footnote" | "reminder" | "mermaid-flowchart" | "mermaid-mindmap" | "mermaid-sequence",
      overrideSlash?: SlashState,
    ) => {
      const current = overrideSlash ?? slashRef.current;
      if (!current) return;
      setSlash(null);
      const block = blockById(contentRef.current.blocks, current.blockId);
      if (!block) return;
      if (quoteContainerParentOf(contentRef.current.blocks, current.blockId) && !isQuoteContainerChildType(type)) {
        notify("引用容器内只支持段落、列表、待办与代码块；请先在容器外插入", "error");
        return;
      }
      const spans = block.spans ?? [];
      const [beforeSlash] = splitSpans(spans, Math.max(0, current.start));
      const [, afterSlash] = splitSpans(spans, Math.max(current.start, current.end));
      const remaining = [...beforeSlash, ...afterSlash];
      const midSentence = current.start > 0;

      // 行内特殊内容（脚注 / 提醒）：剥去 `/命令` 后在触发点插入
      if (special === "footnote" || special === "reminder") {
        mutateContent((draft) => {
          const location = findBlockLocation(draft.blocks, current.blockId);
          if (!location) return;
          location.block.spans = remaining.length ? remaining : [{ text: "" }];
        }, true);
        editorHandles.current.get(current.blockId)?.forceSync(remaining);
        const insertOffset = Math.max(0, current.start);
        window.setTimeout(() => {
          if (special === "footnote") setFootnoteDialog({ mode: "insert", blockId: current.blockId, offset: insertOffset });
          else setReminderDialog({ mode: "insert", blockId: current.blockId, start: insertOffset, end: insertOffset });
        }, 0);
        return;
      }

      const mermaidCode =
        special === "mermaid-flowchart"
          ? MERMAID_TEMPLATES.flowchart.code
          : special === "mermaid-mindmap"
            ? MERMAID_TEMPLATES.mindmap.code
            : special === "mermaid-sequence"
              ? MERMAID_TEMPLATES.sequence.code
              : undefined;

      // 句中触发 `/命令`：保留原块文字（剥掉 `/查询词`），在下方插入新块！
      if (midSentence) {
        const newBlock = createBlock(type, level ? { level } : {});
        if (type === "heading") newBlock.level = level ?? 1;
        if (mermaidCode !== undefined) {
          newBlock.language = "mermaid";
          newBlock.text = mermaidCode;
        }
        let targetFocusId = newBlock.id;
        mutateContent((draft) => {
          const location = findBlockLocation(draft.blocks, current.blockId);
          if (!location) return;
          location.block.spans = remaining;
          if (type === "divider") {
            const paragraph = createBlock("paragraph");
            targetFocusId = paragraph.id;
            location.siblings.splice(location.index + 1, 0, newBlock, paragraph);
          } else {
            location.siblings.splice(location.index + 1, 0, newBlock);
          }
        }, true);
        editorHandles.current.get(current.blockId)?.forceSync(remaining);
        window.setTimeout(() => {
          if (type === "image") setImageDialog({ blockId: newBlock.id, url: "", alt: "", title: "" });
          else if (type === "bookmark") setBookmarkDialog({ blockId: newBlock.id, url: "", alt: "", title: "" });
          else if (type === "file") promptFile(newBlock.id);
          else if (type === "embed") promptEmbed(newBlock.id);
          else if (type === "equation") setEquationDialog({ mode: "block", blockId: newBlock.id, latex: newBlock.latex ?? "" });
          else focusBlockTarget(targetFocusId, "start");
        }, 0);
        return;
      }

      // 行首触发 `/命令`：直接原地转换当前块
      let dividerNextId = "";
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, current.blockId);
        if (!location) return;
        if (type === "divider") {
          const divider = createBlock("divider");
          const paragraph = createBlock("paragraph");
          dividerNextId = paragraph.id;
          location.siblings.splice(location.index, 1, divider, paragraph);
          return;
        }
        const next = convertBlock({ ...location.block, spans: remaining }, type);
        if (mermaidCode !== undefined) {
          next.language = "mermaid";
          next.text = mermaidCode;
          next.spans = undefined;
        } else if (type === "table_of_contents" || type === "subpage_list" || type === "columns" || type === "equation" || type === "quote_container") {
          next.spans = undefined;
        } else {
          next.spans = remaining.length ? remaining : next.spans;
        }
        if (type === "heading" && level) next.level = level;
        location.siblings[location.index] = next;
      }, true);
      editorHandles.current.get(current.blockId)?.forceSync(remaining);
      window.setTimeout(() => {
        if (type === "divider" && dividerNextId) focusBlockTarget(dividerNextId, "start");
        else if (type === "image") setImageDialog({ blockId: current.blockId, url: "", alt: "", title: "" });
        else if (type === "bookmark") setBookmarkDialog({ blockId: current.blockId, url: "", alt: "", title: "" });
        else if (type === "file") promptFile(current.blockId);
        else if (type === "embed") promptEmbed(current.blockId);
        else if (type === "equation") {
          const updated = blockById(contentRef.current.blocks, current.blockId);
          setEquationDialog({ mode: "block", blockId: current.blockId, latex: updated?.latex ?? "" });
        } else focusBlockTarget(current.blockId, "start");
      }, 0);
    },
    [mutateContent, focusBlockTarget, promptFile, promptEmbed, notify],
  );
  applySlashOptionRef.current = applySlashOption;

  const insertMenuBlock = useCallback(
    (type: BlockType, level?: number, mermaidKind?: "flowchart" | "mindmap") => {
      const menu = addMenu;
      setAddMenu(null);
      if (!menu) return;
      // Batch 16：在引用容器子块后面插入时，只能插入容器允许的子块类型。
      if (quoteContainerParentOf(contentRef.current.blocks, menu.blockId) && !isQuoteContainerChildType(type)) {
        notify("引用容器内只支持段落、列表、待办与代码块；请先在容器外插入", "error");
        return;
      }
      if (type === "divider") {
        const divider = createBlock("divider");
        insertBlockAfterLocal(menu.blockId, divider, false);
        const paragraph = createBlock("paragraph");
        insertBlockAfterLocal(divider.id, paragraph);
        return;
      }
      const block = createBlock(type, level ? { level } : {});
      if (type === "heading") block.level = level ?? 1;
      if (mermaidKind) {
        block.language = "mermaid";
        block.text = MERMAID_TEMPLATES[mermaidKind].code;
      }
      const needsDialog =
        type === "image" || type === "bookmark" || type === "file" || type === "embed" || type === "table_of_contents" || type === "subpage_list" || type === "equation";
      insertBlockAfterLocal(menu.blockId, block, !needsDialog);
      if (type === "image") setImageDialog({ blockId: block.id, url: "", alt: "", title: "" });
      if (type === "bookmark") setBookmarkDialog({ blockId: block.id, url: "", alt: "", title: "" });
      if (type === "file") window.setTimeout(() => promptFile(block.id), 0);
      if (type === "embed") window.setTimeout(() => promptEmbed(block.id), 0);
      if (type === "equation") setEquationDialog({ mode: "block", blockId: block.id, latex: block.latex ?? "" });
    },
    [addMenu, insertBlockAfterLocal, promptFile, promptEmbed, notify],
  );

  const blockMenuActions = useMemo(() => {
    if (!blockMenu) return null;
    const block = blockById(content.blocks, blockMenu.blockId);
    if (!block) return null;
    const location = findBlockLocation(content.blocks, blockMenu.blockId);
    return { block, location };
  }, [blockMenu, content]);

  const doMoveBlock = useCallback(
    (direction: -1 | 1) => {
      const menu = blockMenu;
      if (!menu) return;
      setBlockMenu(null);
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, menu.blockId);
        if (!location) return;
        const target = location.index + direction;
        if (target < 0 || target >= location.siblings.length) return;
        const [moved] = location.siblings.splice(location.index, 1);
        location.siblings.splice(target, 0, moved);
      }, true);
    },
    [blockMenu, mutateContent],
  );

  const doDuplicateBlock = useCallback(() => {
    const menu = blockMenu;
    if (!menu) return;
    setBlockMenu(null);
    mutateContent((draft) => {
      const location = findBlockLocation(draft.blocks, menu.blockId);
      if (!location) return;
      location.siblings.splice(location.index + 1, 0, cloneBlockDeep(location.block));
    }, true);
  }, [blockMenu, mutateContent]);

  const doDeleteBlock = useCallback(() => {
    const menu = blockMenu;
    if (!menu) return;
    setBlockMenu(null);
    removeBlockLocal(menu.blockId);
  }, [blockMenu, removeBlockLocal]);

  const dragStart = useCallback((blockId: string) => {
    setDraggingBlockId(blockId);
    setDropTarget(null);
  }, []);

  const dragOverBlock = useCallback(
    (blockId: string, position: "before" | "after") => {
      setDropTarget((current) => {
        if (current?.blockId === blockId && current.position === position) return current;
        return { blockId, position };
      });
    },
    [],
  );

  const dragEnd = useCallback(() => {
    setDraggingBlockId(null);
    setDropTarget(null);
  }, []);

  const drop = useCallback(() => {
    const source = draggingBlockId;
    const target = dropTarget;
    setDraggingBlockId(null);
    setDropTarget(null);
    if (!source || !target) return;
    // Batch 16：目标落在引用容器内时只接受段落 / 列表 / 待办 / 代码，且不超过 20 个子块。
    if (!canMoveBlockInTree(contentRef.current.blocks, source, target.blockId, target.position)) {
      notify("该位置不能放置这个块（引用容器内只支持段落、列表、待办与代码块）", "error");
      return;
    }
    mutateContent((draft) => {
      moveBlockInTree(draft.blocks, source, target.blockId, target.position);
    }, true);
  }, [draggingBlockId, dropTarget, mutateContent, notify]);

  const appendChild = useCallback(
    (toggleId: string) => {
      const child = createBlock("paragraph");
      let blocked = false;
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, toggleId);
        if (!location) return;
        const children = location.block.children ?? [];
        if (location.block.type === "quote_container" && children.length >= MAX_QUOTE_CONTAINER_CHILDREN) {
          blocked = true;
          return;
        }
        location.block.children = [...children, child];
      }, true);
      if (blocked) {
        notify(`引用容器最多 ${MAX_QUOTE_CONTAINER_CHILDREN} 个子块`, "error");
        return;
      }
      window.setTimeout(() => focusBlockTarget(child.id, "start"), 0);
    },
    [mutateContent, focusBlockTarget, notify],
  );

  const submitImage = useCallback(
    (url: string, alt: string) => {
      if (!imageDialog) return;
      const trimmedUrl = url.trim();
      if (!trimmedUrl) return;
      const existing = blockById(contentRef.current.blocks, imageDialog.blockId);
      changeBlock(imageDialog.blockId, {
        src: trimmedUrl,
        ...(alt.trim() ? { alt: alt.trim() } : existing?.alt ? {} : { alt: "" }),
      });
      setImageDialog(null);
    },
    [imageDialog, changeBlock],
  );

  // ------------------------------------------------- 公式 / 提及（Batch 2）
  /** 格式栏 Σ：在光标处插入行内公式（打开 latex 输入 + 实时预览弹层）。 */
  const openInsertInlineEquation = useCallback(() => {
    const current = selectionRef.current;
    if (!current) {
      notify("先点击要插入公式的位置", "error");
      return;
    }
    setEquationDialog({ mode: "inline-insert", blockId: current.blockId, start: current.end, latex: "" });
  }, [notify]);

  const editInlineEquation = useCallback((blockId: string, latex: string) => {
    setEquationDialog({ mode: "inline-edit", blockId, latex });
  }, []);

  const editEquationBlock = useCallback(
    (blockId: string) => {
      const block = blockById(contentRef.current.blocks, blockId);
      setEquationDialog({ mode: "block", blockId, latex: block?.latex ?? "" });
    },
    [],
  );

  /**
   * 提交公式弹层：
   *   - inline-insert：在记录的光标偏移插入公式 span；
   *   - inline-edit：替换该块内第一个匹配 LaTeX 的行内公式；
   *   - block：写回公式块 latex。
   * 删除由弹层的「删除公式」单独处理（空内容不保存）。
   */
  const submitEquation = useCallback(
    (latex: string) => {
      const dialog = equationDialog;
      if (!dialog) return;
      const clean = latex.trim();
      if (!clean) {
        notify("公式内容不能为空", "error");
        return;
      }
      const trimmed = clean.slice(0, MAX_EQUATION_LATEX);
      if (dialog.mode === "block") {
        changeBlock(dialog.blockId, { latex: trimmed });
      } else {
        mutateContent((draft) => {
          const location = findBlockLocation(draft.blocks, dialog.blockId);
          if (!location) return;
          const spans = location.block.spans ?? [];
          location.block.spans =
            dialog.mode === "inline-insert"
              ? insertEquationInSpans(spans, dialog.start, trimmed)
              : replaceInlineEquation(spans, dialog.latex, trimmed);
        }, true);
        window.setTimeout(() => focusBlockTarget(dialog.blockId, "end"), 0);
      }
      setEquationDialog(null);
    },
    [changeBlock, equationDialog, focusBlockTarget, mutateContent, notify],
  );

  const deleteEquation = useCallback(() => {
    const dialog = equationDialog;
    if (!dialog) return;
    if (dialog.mode === "block") {
      removeBlockLocal(dialog.blockId);
    } else if (dialog.mode === "inline-edit") {
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, dialog.blockId);
        if (!location) return;
        location.block.spans = removeInlineEquation(location.block.spans ?? [], dialog.latex);
      }, true);
      window.setTimeout(() => focusBlockTarget(dialog.blockId, "end"), 0);
    }
    setEquationDialog(null);
  }, [equationDialog, focusBlockTarget, mutateContent, removeBlockLocal]);

  /** InlineEditor 输入 @ 上报：打开/更新/关闭提及菜单。 */
  const handleMention = useCallback((blockId: string, trigger: MentionTrigger | null) => {
    if (!trigger) {
      setMentionMenu(null);
      return;
    }
    const position = clampMenu(trigger.x, trigger.y);
    setMentionMenu({ blockId, query: trigger.query, start: trigger.start, end: trigger.end, ...position });
  }, []);

  /** 选中一条提及：替换 @查询词 区间为 mention span。 */
  const insertMention = useCallback(
    (mention: Mention) => {
      const menu = mentionMenu;
      if (!menu) return;
      setMentionMenu(null);
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, menu.blockId);
        if (!location) return;
        location.block.spans = insertMentionInSpans(location.block.spans ?? [], menu.start, menu.end, mention);
      }, true);
      window.setTimeout(() => focusBlockTarget(menu.blockId, "end"), 0);
    },
    [mentionMenu, mutateContent, focusBlockTarget],
  );
  insertMentionRef.current = insertMention;

  /** @文档 点击：先把当前修改落库，再切换到目标文档（Editor 外壳 remount）。 */
  const openMentionDoc = useCallback(
    async (docId: string, _title?: string) => {
      if (!docId) return;
      if (docId === id) {
        notify("已经在这篇文档里");
        return;
      }
      await flushSave(true);
      if (onOpenDoc) onOpenDoc(docId);
      else notify("当前环境不支持跳转文档", "error");
    },
    [flushSave, id, notify, onOpenDoc],
  );

  const openMentionUser = useCallback(
    (name: string) => {
      notify(`@${name}（用户提及仅展示，不支持跳转）`);
    },
    [notify],
  );

  // ----------------------------------------- 脚注 / 日期提醒（Batch 5）
  /** 文档脚注编号表：正文上标与文末脚注区共用。 */
  const footnoteNumbers = useMemo(() => footnoteNumbering(content), [content]);
  /**
   * 整篇翻译副本的原文来源（Batch 11）：新文档 `content.meta.translatedFrom` 由服务端写入，
   * 普通文档为 undefined（不显示「译文」徽标）。
   */
  const translatedFrom = content.meta?.translatedFrom;

  /** 格式栏「脚注」：在光标处插入编号脚注（弹层填写正文后写入模型）。 */
  const openInsertFootnote = useCallback(() => {
    const current = selectionRef.current;
    if (!current) {
      notify("先点击要插入脚注的位置", "error");
      return;
    }
    setFootnoteDialog({ mode: "insert", blockId: current.blockId, offset: current.end });
  }, [notify]);

  const editFootnote = useCallback((blockId: string, footnote: Footnote) => {
    setFootnoteDialog({ mode: "edit", blockId, footnote });
  }, []);

  const submitFootnote = useCallback(
    (text: string) => {
      const dialog = footnoteDialog;
      if (!dialog) return;
      const clean = text.trim().slice(0, MAX_FOOTNOTE_TEXT);
      if (!clean) {
        notify("脚注内容不能为空", "error");
        return;
      }
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, dialog.blockId);
        if (!location) return;
        location.block.spans =
          dialog.mode === "insert"
            ? insertFootnoteInSpans(location.block.spans ?? [], dialog.offset, clean)
            : updateFootnoteInSpans(location.block.spans ?? [], dialog.footnote.id, clean);
      }, true);
      window.setTimeout(() => focusBlockTarget(dialog.blockId, "end"), 0);
      setFootnoteDialog(null);
      notify(dialog.mode === "insert" ? "已插入脚注（文档末尾自动生成脚注区）" : "已更新脚注");
    },
    [focusBlockTarget, footnoteDialog, mutateContent, notify],
  );

  const deleteFootnote = useCallback(() => {
    const dialog = footnoteDialog;
    if (!dialog) return;
    if (dialog.mode === "edit") {
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, dialog.blockId);
        if (!location) return;
        location.block.spans = removeFootnoteInSpans(location.block.spans ?? [], dialog.footnote.id);
      }, true);
      notify("已删除脚注");
    }
    setFootnoteDialog(null);
  }, [footnoteDialog, mutateContent, notify]);

  /** 打开提醒弹层：@ 菜单替换 @查询区间，`/提醒` 替换斜杠命令文本。 */
  const openInsertReminder = useCallback((blockId: string, start: number, end: number) => {
    setReminderDialog({ mode: "insert", blockId, start, end });
  }, []);

  const submitReminder = useCallback(
    (at: string, text: string) => {
      const dialog = reminderDialog;
      if (!dialog) return;
      const canonical = sanitizeReminderAt(at);
      if (!canonical) {
        notify("提醒时间无效：请选择有效日期时间（最远可设到未来 10 年）", "error");
        return;
      }
      const clean = text.trim().slice(0, MAX_REMINDER_TEXT);
      const reminder: Reminder = { at: canonical, ...(clean ? { text: clean } : {}) };
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, dialog.blockId);
        if (!location) return;
        location.block.spans =
          dialog.mode === "insert"
            ? insertReminderInSpans(location.block.spans ?? [], dialog.start, dialog.end, reminder)
            : updateReminderInSpans(
                location.block.spans ?? [],
                { at: dialog.reminder.at, text: dialog.reminder.text },
                reminder,
              );
      }, true);
      window.setTimeout(() => focusBlockTarget(dialog.blockId, "end"), 0);
      setReminderDialog(null);
      notify(dialog.mode === "insert" ? `已插入提醒：${reminderLabel(reminder)}` : "已更新提醒");
    },
    [focusBlockTarget, mutateContent, notify, reminderDialog],
  );

  const deleteReminder = useCallback(() => {
    const dialog = reminderDialog;
    if (!dialog) return;
    if (dialog.mode === "edit") {
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, dialog.blockId);
        if (!location) return;
        location.block.spans = removeReminderInSpans(location.block.spans ?? [], dialog.reminder.at, dialog.reminder.text);
      }, true);
      notify("已删除提醒");
    }
    setReminderDialog(null);
  }, [mutateContent, notify, reminderDialog]);

  /** 点击提醒胶囊：切换完成状态（过期未完成时标红）；Shift+点击打开编辑 / 删除弹层。 */
  const toggleReminder = useCallback(
    (blockId: string, reminder: Reminder) => {
      mutateContent((draft) => {
        const location = findBlockLocation(draft.blocks, blockId);
        if (!location) return;
        location.block.spans = toggleReminderDoneInSpans(location.block.spans ?? [], reminder.at, reminder.text);
      }, true);
    },
    [mutateContent],
  );

  const editReminder = useCallback((blockId: string, reminder: Reminder) => {
    setReminderDialog({ mode: "edit", blockId, reminder });
  }, []);

  /** @ 菜单「提醒」：关闭提及菜单并打开提醒弹层（替换 @查询词 区间）。 */
  const openReminderFromMention = useCallback(() => {
    const menu = mentionMenu;
    if (!menu) return;
    setMentionMenu(null);
    openInsertReminder(menu.blockId, menu.start, menu.end);
  }, [mentionMenu, openInsertReminder]);

  // ------------------------------------------- AI 写作助手（Batch 5）
  /** 打开 AI 面板：把当前选区文本带入（润色 / 翻译使用）。 */
  const openAiPanel = useCallback(() => {
    const current = selectionRef.current;
    const source = current ? blockById(contentRef.current.blocks, current.blockId) : undefined;
    const plain = source ? textOfSpans(source.spans) : "";
    const text = current && current.start !== current.end ? plain.slice(current.start, current.end) : "";
    setAiSelection(current && text ? { blockId: current.blockId, start: current.start, end: current.end, text } : null);
    setAiError(null);
    setAiOpen(true);
  }, []);

  /** 执行一次 AI 动作：先落盘正文（服务端据此生成 Markdown），再请求 /docs/:id/ai。 */
  const runAi = useCallback(
    async (action: DocsAiAction) => {
      if (aiLoading) return;
      const request = buildDocAiRequest({
        action,
        selection: aiSelection?.text ?? "",
        instruction: aiInstruction,
      });
      if (!request) {
        setAiError("未知的 AI 动作");
        return;
      }
      // Batch 8：改写必须有选区（≤2000 字），发送前给出中文提示（服务端同样校验）。
      const invalid = validateDocAiRequest(request);
      if (invalid) {
        setAiError(invalid);
        notify(invalid, "error");
        return;
      }
      setAiLoading(true);
      setAiError(null);
      setAiResult(null);
      try {
        await flushSave(true);
        const response = await docApi.runDocAi(id, request);
        if (!mountedRef.current) return;
        setAiResult({ action: response.action, text: response.text, model: response.model });
      } catch (error) {
        if (!mountedRef.current) return;
        const message = error instanceof Error ? error.message : "AI 生成失败";
        setAiError(message);
        notify(message, "error");
      } finally {
        if (mountedRef.current) setAiLoading(false);
      }
    },
    [aiInstruction, aiLoading, aiSelection, flushSave, id, notify],
  );

  const insertAiResult = useCallback(() => {
    const result = aiResult;
    if (!result) return;
    const blocks = aiMarkdownToBlocks(result.text);
    if (!blocks.length) {
      notify("AI 结果为空，无法插入", "error");
      return;
    }
    mutateContent((draft) => {
      draft.blocks.push(...blocks);
    }, true);
    setAiOpen(false);
    notify(`已把 AI 结果（${blocks.length} 个块）插入到文末`);
  }, [aiResult, mutateContent, notify]);

  const replaceAiSelection = useCallback(() => {
    const result = aiResult;
    const target = aiSelection;
    if (!result) return;
    if (!target) {
      notify("没有可替换的选区：请先在正文选中文字再打开 AI", "error");
      return;
    }
    mutateContent((draft) => {
      const location = findBlockLocation(draft.blocks, target.blockId);
      if (!location) return;
      location.block.spans = replaceRangeWithTextInSpans(location.block.spans ?? [], target.start, target.end, result.text);
    }, true);
    setAiOpen(false);
    notify("已用 AI 结果替换选中内容");
  }, [aiResult, aiSelection, mutateContent, notify]);

  const copyAiResult = useCallback(async () => {
    const result = aiResult;
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.text);
      notify("已复制 AI 结果");
    } catch {
      notify("复制失败，请手动选择结果文本复制", "error");
    }
  }, [aiResult, notify]);

  // ------------------------------- 与文档对话（Ask AI，Batch 13）
  /** 打开「与文档对话」：捕获当前选区（有选区 = 基于选中内容问答，否则整篇）。 */
  const openAskPanel = useCallback(() => {
    const current = selectionRef.current;
    const source = current ? blockById(contentRef.current.blocks, current.blockId) : undefined;
    const plain = source ? textOfSpans(source.spans) : "";
    const text = current && current.start !== current.end ? plain.slice(current.start, current.end).trim() : "";
    setAiOpen(false);
    setAskSelection(text);
    setAskError(null);
    setAskOpen(true);
  }, []);

  /** AI 面板里的入口：关掉 AI 面板，带着 AI 面板捕获的选区打开问答面板。 */
  const openAskFromAiPanel = useCallback(() => {
    setAiOpen(false);
    setAskSelection(aiSelection?.text ?? "");
    setAskError(null);
    setAskOpen(true);
  }, [aiSelection]);

  /**
   * 发送一次问答：先 flush 保存正文（服务端从数据库读取最新 blocks 检索），再请求
   * `POST /docs/:id/ask`（只读）；历史只带最近 6 轮。失败时撤回本轮用户消息并恢复
   * 输入，方便直接重试（失败轮次不进入多轮历史）。
   */
  const sendAskQuestion = useCallback(async () => {
    if (askLoading) return;
    const invalid = validateAskQuestion(askInput);
    if (invalid) {
      setAskError(invalid);
      notify(invalid, "error");
      return;
    }
    const request = buildDocsAskRequest({
      question: askInput,
      selection: askSelection,
      history: historyFromAskMessages(askMessages),
    });
    if (!request) {
      setAskError(ASK_EMPTY_QUESTION_MESSAGE);
      return;
    }
    askSeqRef.current += 1;
    const userMessage: AskChatMessage = {
      id: `ask_u_${Date.now()}_${askSeqRef.current}`,
      role: "user",
      text: request.question,
    };
    setAskMessages((prev) => [...prev, userMessage]);
    setAskInput("");
    setAskError(null);
    setAskNotice(null);
    setAskLoading(true);
    try {
      await flushSave(true);
      const response = await docApi.askDoc(id, request);
      if (!mountedRef.current) return;
      askSeqRef.current += 1;
      setAskMessages((prev) => [
        ...prev,
        {
          id: `ask_a_${Date.now()}_${askSeqRef.current}`,
          role: "assistant",
          text: response.answer,
          citations: response.citations ?? [],
          model: response.model,
        },
      ]);
    } catch (error) {
      if (!mountedRef.current) return;
      const message = error instanceof Error ? error.message : "文档问答失败";
      setAskMessages((prev) => prev.filter((item) => item.id !== userMessage.id));
      setAskInput(request.question);
      setAskError(message);
      notify(message, "error");
    } finally {
      if (mountedRef.current) setAskLoading(false);
    }
  }, [askInput, askLoading, askMessages, askSelection, flushSave, id, notify]);

  /** 清空对话：只清 UI 消息与提示，不改文档。 */
  const clearAskConversation = useCallback(() => {
    setAskMessages([]);
    setAskError(null);
    setAskNotice(null);
  }, []);

  /**
   * 插入回答：`end` 追加到文末、`after` 插入到当前光标所在块之后、`copy` 复制到剪贴板。
   * 插入走一次 `mutateContent`（一次撤销快照 + 一次 800ms 自动保存，保存带 expectedRevision）。
   */
  const insertAskAnswer = useCallback(
    (message: AskChatMessage, mode: "end" | "after" | "copy") => {
      if (mode === "copy") {
        void navigator.clipboard
          .writeText(message.text)
          .then(() => notify("已复制回答到剪贴板"))
          .catch(() => notify("复制失败，请手动选择回答文本复制", "error"));
        return;
      }
      if (locked) {
        notify("文档已锁定，正文只读；请先解锁后再插入", "error");
        return;
      }
      const blocks = aiMarkdownToBlocks(message.text);
      if (!blocks.length) {
        notify("回答为空，无法插入", "error");
        return;
      }
      if (mode === "after") {
        const anchorId = selectionRef.current?.blockId;
        const anchor = anchorId ? findBlockLocation(contentRef.current.blocks, anchorId) : undefined;
        if (anchorId && anchor) {
          mutateContent((draft) => {
            const location = findBlockLocation(draft.blocks, anchorId);
            if (!location) return;
            location.siblings.splice(location.index + 1, 0, ...blocks);
          }, true);
          setAskNotice(`已将回答（${blocks.length} 个块）插入到光标所在块之后，并自动保存`);
          notify(`已将回答（${blocks.length} 个块）插入到光标后`);
          return;
        }
      }
      mutateContent((draft) => {
        draft.blocks.push(...blocks);
      }, true);
      setAskNotice(`已将回答（${blocks.length} 个块）插入到文末，并自动保存`);
      notify(`已将回答（${blocks.length} 个块）插入到文末`);
    },
    [locked, mutateContent, notify],
  );

  /** 点击引用块：滚动到对应块并临时高亮（不抢输入焦点、不改正文）。 */
  const locateAskCitation = useCallback(
    (blockId: string) => {
      scrollToBlock(blockId);
      window.setTimeout(() => {
        const element = document.querySelector<HTMLElement>(`.doc-editor [data-block-id="${blockId}"]`);
        if (!element) {
          notify("引用块已不存在（可能已被删除或版本已更新）", "error");
          return;
        }
        element.classList.add("doc-block-cite-flash");
        window.setTimeout(() => element.classList.remove("doc-block-cite-flash"), 2400);
      }, 320);
    },
    [notify, scrollToBlock],
  );

  // ---------------------------------------- 整篇 AI 翻译生成副本（Batch 11）
  /**
   * 整篇翻译：先 flush 保存当前正文（服务端据此读取 Markdown），再请求
   * `POST /docs/:id/translate`；成功后 toast 提示并**直接打开新文档副本**，
   * 原文保持不变（评论 / 版本不复制）。
   */
  const runWholeDocTranslate = useCallback(async () => {
    if (translateLoading) return;
    setTranslateError(null);
    setTranslateLoading(true);
    try {
      await flushSave(true);
      const request = buildTranslateRequest({ target: translateTarget, title: translateTitle });
      const response = await docApi.translateDoc(id, request);
      if (!mountedRef.current) return;
      setAiOpen(false);
      notify(
        `已生成译文《${response.translatedTitle}》（${response.stats.blocks} 块 / ${formatTranslateBytes(response.stats.bytes)}），正在打开…`,
      );
      if (onOpenDoc) onOpenDoc(response.item.id);
      else notify("译文已生成，请在文档列表中打开", "error");
    } catch (error) {
      if (!mountedRef.current) return;
      const message = error instanceof Error ? error.message : "整篇翻译失败";
      setTranslateError(message);
      notify(message, "error");
    } finally {
      if (mountedRef.current) setTranslateLoading(false);
    }
  }, [flushSave, id, notify, onOpenDoc, translateLoading, translateTarget, translateTitle]);

  // ------------------------------------------- 文档演示模式（Batch 12）
  /**
   * 进入全屏演示：先 flush 保存当前正文（避免放映的是未保存内容），再交给
   * `DocPresenter`。演示是纯前端只读放映（不发新请求、不改正文），Esc / ✕ 退出。
   */
  const openPresent = useCallback(async () => {
    setExportMenu(false);
    setPageMenu(false);
    setPanel(null);
    setFormatPainter(null);
    clearBlockSelection();
    await flushSave(true);
    if (!mountedRef.current) return;
    setPresentOpen(true);
  }, [clearBlockSelection, flushSave]);

  /** 提及候选：当前本地用户名 + 过滤后的文档（最多 8 条）。 */
  const mentionCandidates = useMemo(() => {
    const query = mentionMenu?.query.trim().toLowerCase() ?? "";
    const docs = mentionDocs
      .filter((doc) => doc.id !== id)
      .filter((doc) => !query || doc.title.toLowerCase().includes(query))
      .slice(0, 8);
    return { docs, query };
  }, [id, mentionDocs, mentionMenu?.query]);

  const submitBookmark = useCallback(
    (url: string, title: string) => {
      if (!bookmarkDialog) return;
      changeBlock(bookmarkDialog.blockId, { url: url.trim(), title: title.trim() });
      setBookmarkDialog(null);
    },
    [bookmarkDialog, changeBlock],
  );

  const openComments = useCallback(
    (blockId?: string, quoteText?: string) => {
      setPanel("comments");
      setCommentQuoteText(quoteText?.trim() ? quoteText.trim() : null);
      const anchor = blockId ?? selectionRef.current?.blockId ?? null;
      if (anchor) {
        setCommentAnchor(anchor);
        if (!quoteText) setSelection({ blockId: anchor, start: 0, end: 0 });
      }
    },
    [],
  );

  /** 划词悬浮工具栏「💬 评论」：带入精确选区文字并打开评论面板。 */
  const openSelectionComment = useCallback(() => {
    const current = selectionRef.current;
    if (!current || current.start === current.end) {
      openComments();
      return;
    }
    const source = blockById(contentRef.current.blocks, current.blockId);
    const plain = source ? textOfSpans(source.spans) : "";
    const quoted = plain.slice(current.start, current.end).trim();
    openComments(current.blockId, quoted);
  }, [openComments]);

  /** 划词悬浮工具栏一键 AI 润色 / 翻译：打开 AI 面板并立即触发对应动作。 */
  const runQuickSelectionAi = useCallback(
    async (action: DocsAiAction) => {
      const current = selectionRef.current;
      const source = current ? blockById(contentRef.current.blocks, current.blockId) : undefined;
      const plain = source ? textOfSpans(source.spans) : "";
      const text = current && current.start !== current.end ? plain.slice(current.start, current.end) : "";
      const captured = current && text ? { blockId: current.blockId, start: current.start, end: current.end, text } : null;
      setAiSelection(captured);
      setAiError(null);
      setAiResult(null);
      setAiOpen(true);
      if (!captured || aiLoading) return;
      const request = buildDocAiRequest({ action, selection: captured.text, instruction: aiInstruction });
      if (!request) return;
      setAiLoading(true);
      try {
        await flushSave(true);
        const response = await docApi.runDocAi(id, request);
        if (!mountedRef.current) return;
        setAiResult({ action: response.action, text: response.text, model: response.model });
      } catch (error) {
        if (!mountedRef.current) return;
        const message = error instanceof Error ? error.message : "AI 生成失败";
        setAiError(message);
      } finally {
        if (mountedRef.current) setAiLoading(false);
      }
    },
    [aiInstruction, aiLoading, flushSave, id],
  );

  const handleCommentsChanged = useCallback((list: DocComment[]) => {
    setComments(list);
  }, []);

  // ---------------------------------------------- 图片区域评论（Batch 6）
  /** 面板里短暂高亮某条评论（点击图片标记 / 新建后定位）。 */
  const highlightComment = useCallback((commentId: string | null) => {
    setCommentHighlight(commentId);
    if (commentHighlightTimer.current) window.clearTimeout(commentHighlightTimer.current);
    if (commentId) {
      commentHighlightTimer.current = window.setTimeout(() => setCommentHighlight(null), 2600);
    }
  }, []);

  /** 在图片上闪烁一块区域（评论面板「定位图片区域」/ 点击标记时反馈位置）。 */
  const flashImageAnchor = useCallback((blockId: string, rect: ImageCommentRect) => {
    setImageFlash({ blockId, rect, nonce: Date.now() + Math.random() });
    if (imageFlashTimer.current) window.clearTimeout(imageFlashTimer.current);
    imageFlashTimer.current = window.setTimeout(() => setImageFlash(null), 1800);
  }, []);

  /** 点击图片编号标记：打开评论面板、高亮对应评论并闪烁区域。 */
  const openImageComment = useCallback(
    (blockId: string, commentId: string, rect: ImageCommentRect) => {
      setPanel("comments");
      setCommentAnchor(blockId);
      highlightComment(commentId);
      flashImageAnchor(blockId, rect);
    },
    [flashImageAnchor, highlightComment],
  );

  /** 评论面板「定位图片区域」：滚动到图片块 + 闪烁矩形 + 高亮评论。 */
  const locateImageComment = useCallback(
    (comment: DocComment) => {
      if (!comment.anchor) return;
      const rect = normalizeAnchorRect(comment.anchor.rect);
      if (!rect) return;
      scrollToBlock(comment.anchor.blockId);
      flashImageAnchor(comment.anchor.blockId, rect);
      highlightComment(comment.id);
      setCommentAnchor(comment.anchor.blockId);
    },
    [flashImageAnchor, highlightComment, scrollToBlock],
  );

  /** 图片框选提交：创建带 anchor 的评论（写入会推进 revision，需同步回本地）。 */
  const addImageComment = useCallback(
    async (blockId: string, rect: ImageCommentRect, body: string): Promise<boolean> => {
      const text = body.trim();
      if (!text) return false;
      try {
        const result = await docApi.addComment(id, { body: text, anchor: { blockId, rect } });
        if (typeof result.revision === "number") applyRevision(result.revision);
        // 直接把新评论并入本地列表（图片标记立即出现），面板挂载时会再拉一次最新线程。
        setComments((previous) =>
          previous.some((comment) => comment.id === result.comment.id) ? previous : [...previous, result.comment],
        );
        setCommentsRefresh((value) => value + 1);
        setPanel("comments");
        setCommentAnchor(blockId);
        highlightComment(result.comment.id);
        notify("已添加图片区域评论");
        return true;
      } catch (error) {
        notify(error instanceof Error ? error.message : "添加图片区域评论失败", "error");
        return false;
      }
    },
    [applyRevision, highlightComment, id, notify],
  );

  // -------------------------------------------------------------- title & meta
  const changeTitle = (value: string) => {
    setTitle(value);
    queueMeta({ title: value });
  };

  const pickIcon = (emoji: string) => {
    setIcon(emoji);
    queueMeta({ icon: emoji });
  };

  const removeIcon = () => {
    setIcon(undefined);
    setIconMenu(false);
    queueMeta({ icon: null });
    notify("已移除图标");
  };

  const pickCover = (value: string | null) => {
    setCover(value ?? undefined);
    setCoverPicker(false);
    queueMeta({ cover: value });
  };

  const changeIconSize = (size: DocIconSize) => {
    setIconSize(size);
    patchLocalMeta(withIconPrefs(contentRef.current.meta, { iconSize: size }));
    queueMeta({ iconSize: size });
  };

  const changeIconPosition = (position: DocIconPosition) => {
    setIconPosition(position);
    patchLocalMeta(withIconPrefs(contentRef.current.meta, { iconPosition: position }));
    queueMeta({ iconPosition: position });
  };

  /** 锁定 / 解锁（Batch 4）：锁定立即生效；解锁需确认弹窗，成功后正文恢复可编辑。 */
  const setLockState = useCallback(
    async (nextLocked: boolean) => {
      // 先落盘未保存的正文，避免锁定瞬间的自动保存被服务端 403 拒绝。
      if (nextLocked) await flushSave(true);
      setLocked(nextLocked);
      patchLocalMeta(withDocLock(contentRef.current.meta, nextLocked));
      queueMeta({ locked: nextLocked });
      // 锁定状态要赶在任何正文保存之前落库（锁定时服务端会拒绝正文写）。
      await flushMeta();
      conflictPendingRef.current = false;
      notify(nextLocked ? "文档已锁定：正文只读，评论 / 版本 / 导出仍可用" : "已解锁，可以继续编辑正文");
    },
    [flushMeta, flushSave, notify, patchLocalMeta, queueMeta],
  );

  const handleLockToggle = () => {
    if (locked) setUnlockConfirm(true);
    else void setLockState(true);
  };

  const confirmUnlock = async () => {
    await setLockState(false);
    setUnlockConfirm(false);
  };

  const toggleStar = async () => {
    const next = !starred;
    setStarred(next);
    // 收藏也是带 expectedRevision 的写：等正文/属性写完成后再发，避免自撞 409。
    if (savingRef.current) await waitForWriteFlag(savingRef);
    if (metaSavingRef.current) await waitForWriteFlag(metaSavingRef);
    try {
      const response = await docApi.patchDoc(id, { starred: next, expectedRevision: revisionRef.current });
      applyRevision(revisionOf(response, revisionRef.current));
      setItem(response.item);
    } catch (error) {
      if (isRevisionConflict(error)) {
        await handleRevisionConflict();
        return;
      }
      setStarred(!next);
      notify(error instanceof Error ? error.message : "更新收藏失败", "error");
    }
  };

  const backToList = useCallback(async () => {
    await flushMeta();
    await flushSave(true);
    // Batch 16：离开编辑器时移除 `?read=1`，避免下次打开任意文档又进入阅读态。
    if (readModeRef.current) {
      readModeRef.current = false;
      setReadMode(false);
      syncReadModeUrl(false);
    }
    onClose();
  }, [flushMeta, flushSave, onClose, syncReadModeUrl]);

  const exportDoc = useCallback(
    async (format: "md" | "html" | "docx") => {
      setExportMenu(false);
      try {
        await flushSave(true);
        await docApi.downloadDocExport(id, format, title || "文档");
        notify(`已导出 ${format.toUpperCase()}`);
      } catch (error) {
        notify(error instanceof Error ? error.message : "导出失败", "error");
      }
    },
    [flushSave, id, title, notify],
  );

  // ------------------------------------------------ 导出长图（PNG，Batch 7）
  /** 顶栏导出菜单「长图（PNG）」入口：先渲染隐藏的只读正文，再异步光栅化。 */
  const startLongImageExport = useCallback(() => {
    setExportMenu(false);
    const canvasWidth = canvasRef.current?.getBoundingClientRect().width ?? 794;
    setImageSourceWidth(normalizeLongImageWidth(canvasWidth));
    setImageExporting(true);
  }, []);

  /** 隐藏正文挂载完成后执行导出：先 flush 保存，再按 4000px 分页转成 PNG 下载。 */
  useEffect(() => {
    if (!imageExporting || imageExportRunRef.current) return;
    const node = imageSourceRef.current;
    if (!node) return;
    imageExportRunRef.current = true;
    void (async () => {
      try {
        await flushSaveRef.current(true);
        const currentUser = getCurrentUser();
        const result = await exportLongImage({
          node,
          title: titleRef.current || "未命名文档",
          width: imageSourceWidth,
          extraCss: katexRawCss,
          // 图片读取与共享请求层使用同一本地身份（x-user），否则多用户工作区可能 401。
          requestHeaders: currentUser ? { "x-user": encodeURIComponent(currentUser) } : undefined,
        });
        if (!mountedRef.current) return;
        const firstFile = result.plan.segments[0]?.filename ?? "长图.png";
        const base =
          result.files > 1 ? `已导出长图 ${result.files} 张（${firstFile} 等）` : `已导出长图：${firstFile}`;
        const notes: string[] = [];
        if (result.skippedImages) notes.push(`${result.skippedImages} 张图片无法内联（跨域或读取失败），已用占位符`);
        if (result.skippedEmbeds) notes.push(`${result.skippedEmbeds} 个内嵌网页 / 视频未渲染`);
        notes.push(...result.plan.warnings);
        notify(notes.length ? `${base}；注意：${notes.join("；")}` : base);
      } catch (error) {
        if (mountedRef.current) {
          notify(`生成长图失败：${error instanceof Error ? error.message : "未知错误"}`, "error");
        }
      } finally {
        imageExportRunRef.current = false;
        if (mountedRef.current) setImageExporting(false);
      }
    })();
  }, [imageExporting, imageSourceWidth, notify]);

  const moveToTrash = useCallback(async () => {
    try {
      await flushSave(true);
      await docApi.trashDoc(id);
      setTrashConfirm(false);
      notify("已移入回收站");
      onClose();
    } catch (error) {
      notify(error instanceof Error ? error.message : "移入回收站失败", "error");
    }
  }, [flushSave, id, notify, onClose]);

  const restoreFromTrash = useCallback(async () => {
    try {
      await docApi.restoreDoc(id);
      notify("已恢复到文档列表");
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : "恢复失败", "error");
    }
  }, [id, notify, load]);

  const openLinkDialog = useCallback(() => {
    const current = selectionRef.current;
    if (!current || current.start === current.end) {
      notify("先选中要添加链接的文字", "error");
      return;
    }
    linkSelectionRef.current = current;
    setLinkDialog({ url: "https://" });
  }, [notify]);

  const submitLink = useCallback(
    (url: string) => {
      const current = linkSelectionRef.current ?? selectionRef.current;
      setLinkDialog(null);
      if (!current) return;
      const handle = editorHandles.current.get(current.blockId);
      if (!handle) return;
      handle.select(current.start, current.end);
      handle.format({ kind: "link", value: url.trim() });
    },
    [],
  );

  // ------------------------------------------------- 附件上传 / 内嵌弹窗（Batch 1）
  const handleFilePicked = useCallback(
    async (file: File | undefined) => {
      const blockId = pendingFileBlockRef.current;
      pendingFileBlockRef.current = null;
      if (fileInputRef.current) fileInputRef.current.value = "";
      if (!file || !blockId) return;
      setFileUploading(blockId);
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
          reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
          reader.readAsDataURL(file);
        });
        if (!dataUrl) throw new Error("无法读取文件内容");
        const uploaded = await docApi.uploadFile(file.name, file.type, dataUrl);
        changeBlock(blockId, {
          url: uploaded.url,
          name: uploaded.displayName || file.name,
          mime: uploaded.mime,
          size: uploaded.size,
        });
        notify(`已上传附件「${uploaded.displayName || file.name}」`);
      } catch (error) {
        notify(error instanceof Error ? error.message : "附件上传失败", "error");
      } finally {
        setFileUploading(null);
      }
    },
    [changeBlock, notify],
  );

  const submitEmbed = useCallback(
    (url: string, title: string, kind: EmbedKind) => {
      if (!embedDialog) return;
      const trimmed = url.trim();
      if (!/^https?:\/\/[^\s]+$/i.test(trimmed)) {
        notify("内嵌链接必须是 http(s):// 开头的网址", "error");
        return;
      }
      changeBlock(embedDialog.blockId, { url: trimmed, title: title.trim(), kind });
      setEmbedDialog(null);
    },
    [embedDialog, changeBlock, notify],
  );

  // ---------------------------------------------------- 查找 / 替换（Batch 1）
  /** 把当前命中在 DOM 里选中并滚动到可视区域（行内块用真实选区，输入类控件用 setSelectionRange）。 */
  const scrollAndSelectMatch = useCallback((match: FindMatch) => {
    const blockElement = document.querySelector<HTMLElement>(`.doc-editor [data-block-id="${match.blockId}"]`);
    blockElement?.scrollIntoView({ behavior: "smooth", block: "center" });
    if (match.kind === "inline") {
      const handle = editorHandles.current.get(match.blockId);
      handle?.select(match.start, match.end);
      return;
    }
    const selector =
      match.kind === "code"
        ? "textarea.doc-code-input, textarea.doc-mermaid-input"
        : match.kind === "table"
          ? `[data-cell="${columnIndexToLabel((match.col ?? 0) + 1)}${(match.row ?? 0) + 1}"] textarea, [data-cell="${columnIndexToLabel((match.col ?? 0) + 1)}${(match.row ?? 0) + 1}"] input`
          : match.kind === "alt"
            ? "input.doc-image-alt"
            : match.kind === "file"
              ? "input.doc-file-name-input"
              : match.kind === "embed"
                ? "input.doc-embed-title"
                : match.field === "description"
                  ? "input.doc-bookmark-desc"
                  : "input.doc-bookmark-title";
    const field = blockElement?.querySelector<HTMLElement>(selector);
    if (!field) return;
    field.focus();
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      const start = Math.min(match.start, field.value.length);
      const end = Math.min(match.end, field.value.length);
      field.setSelectionRange(start, end);
    }
  }, []);

  const goToMatch = useCallback(
    (index: number) => {
      if (!findMatchesList.length) return;
      const clamped = ((index % findMatchesList.length) + findMatchesList.length) % findMatchesList.length;
      setFindIndex(clamped);
      scrollAndSelectMatch(findMatchesList[clamped]);
    },
    [findMatchesList, scrollAndSelectMatch],
  );

  const openFind = useCallback(() => {
    setFindOpen(true);
    setShortcutsOpen(false);
    setExportMenu(false);
    setPageMenu(false);
    window.setTimeout(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    }, 30);
  }, []);

  const closeFind = useCallback(() => {
    setFindOpen(false);
    setFindIndex(0);
  }, []);

  useEffect(() => {
    setFindIndex(0);
  }, [findQuery]);

  // @ 提及菜单：打开时加载现有文档列表（最多 8 条），同一次打开内不再重复请求。
  useEffect(() => {
    if (!mentionMenu) return;
    let alive = true;
    docApi
      .listDocs({ limit: 8 })
      .then((items) => {
        if (alive) setMentionDocs(items);
      })
      .catch(() => {
        if (alive) setMentionDocs([]);
      });
    return () => {
      alive = false;
    };
  }, [mentionMenu?.blockId]);

  useEffect(() => {
    if (!findMatchesList.length) {
      if (findIndex !== 0) setFindIndex(0);
      return;
    }
    if (findIndex >= findMatchesList.length) setFindIndex(findMatchesList.length - 1);
  }, [findMatchesList.length, findIndex]);

  const replaceCurrentMatch = useCallback(() => {
    if (!findQuery.trim()) return;
    const match = activeFindMatch;
    if (!match) {
      notify("没有可替换的命中", "error");
      return;
    }
    let replaced = 0;
    mutateContent((draft) => {
      replaced = replaceMatches(draft, findQuery, findReplacement, { all: false, match });
    });
    if (replaced > 0) {
      notify(`已替换 1 处`);
      setFindIndex((index) => Math.max(0, index));
    } else {
      notify("替换失败：没有找到匹配", "error");
    }
  }, [activeFindMatch, findQuery, findReplacement, mutateContent, notify]);

  const replaceAllMatches = useCallback(() => {
    if (!findQuery.trim()) return;
    let replaced = 0;
    mutateContent((draft) => {
      replaced = replaceMatches(draft, findQuery, findReplacement, { all: true });
    });
    if (replaced > 0) {
      notify(`已全部替换 ${replaced} 处`);
      setFindIndex(0);
    } else {
      notify("没有找到可替换的命中", "error");
    }
  }, [findQuery, findReplacement, mutateContent, notify]);

  // --------------------------------------------------------------- shortcuts
  const onRootKeyDownCapture = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const meta = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    const target = event.target as HTMLElement | null;
    const nativeField = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
    /** 焦点是否在「真正输入文字」的控件里（块多选快捷键必须让位给输入框）。 */
    const inTextField =
      nativeField ||
      target?.isContentEditable === true ||
      Boolean(target?.closest?.("input, textarea, select, [contenteditable='true']"));
    // Batch 16：阅读态停用全部编辑快捷键，只保留 Esc 退出（window 层监听负责兜底）。
    if (readModeRef.current) {
      if (event.key === "Escape") {
        event.preventDefault();
        toggleReadMode(false);
      }
      return;
    }
    if (meta && key === "f") {
      event.preventDefault();
      openFind();
      return;
    }
    if (event.key === "Escape") {
      if (findOpen) closeFind();
      if (shortcutsOpen) setShortcutsOpen(false);
      if (formatPainter) setFormatPainter(null);
      // Batch 9：Esc 取消块多选（先于其它状态清理，保证只按一次就退出）。
      if (blockSelectionRef.current.length) clearBlockSelection();
      return;
    }
    if (!meta) {
      // Batch 9：多选态下的批量缩进 / 删除（输入框内仍走原生行为）。
      if (blockSelectionRef.current.length && !nativeField) {
        if (event.key === "Tab") {
          event.preventDefault();
          event.stopPropagation();
          indentSelectedBlocks(event.shiftKey ? -1 : 1);
          return;
        }
        if (event.key === "Delete" || event.key === "Backspace") {
          event.preventDefault();
          event.stopPropagation();
          deleteSelectedBlocks();
          return;
        }
      }
      // `?` 在非输入区域打开快捷键面板（输入框/contentEditable 里仍应正常输入问号）。
      if (event.key === "?" && !nativeField && target?.isContentEditable !== true) {
        event.preventDefault();
        setShortcutsOpen(true);
      }
      return;
    }
    if (key === "s") {
      event.preventDefault();
      void flushSave(true);
      return;
    }
    if (nativeField) return;
    // Batch 9：块多选批量快捷键（Ctrl/⌘+A/C/X/V）。Ctrl+A 在输入框 / contentEditable
    // 内仍是原生全选文字；只有非输入态或多选已激活时才全选块。
    if (key === "a" && (blockSelectionRef.current.length || !inTextField)) {
      event.preventDefault();
      event.stopPropagation();
      selectAllBlocks();
      return;
    }
    if (blockSelectionRef.current.length) {
      if (key === "c") {
        event.preventDefault();
        event.stopPropagation();
        copySelectedBlocks("copy");
        return;
      }
      if (key === "x") {
        event.preventDefault();
        event.stopPropagation();
        copySelectedBlocks("cut");
        return;
      }
      if (key === "v") {
        event.preventDefault();
        event.stopPropagation();
        pasteClipboardBlocks();
        return;
      }
    }
    if (key === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    } else if (key === "y") {
      event.preventDefault();
      redo();
    }
  };

  // ------------------------------------------------------------------- bridge
  const bridge: BlockBridge = {
    readOnly: locked || readMode,
    syncKey,
    focusRequest,
    activeBlockId: selection?.blockId ?? null,
    draggingBlockId,
    dropTarget,
    commentCounts,
    imageCommentPins: imagePinMap,
    imageFlash,
    addImageComment,
    openImageComment,
    tocEntries,
    locateBlock: scrollToBlock,
    registerEditor,
    changeSpans,
    changeBlock,
    convertBlock: convertBlockLocal,
    keyDown: handleKeyDown,
    pasteText,
    pasteImage: (blockId, file) => void pasteImageFile(blockId, file),
    openLinkDialog,
    notify,
    slash: handleSlash,
    openAddMenu,
    openBlockMenu,
    comment: (blockId) => openComments(blockId),
    dragStart,
    dragOverBlock,
    dragEnd,
    drop,
    insertAfter: (blockId, block) => insertBlockAfterLocal(blockId, block),
    changeColumns,
    appendChild,
    focusBlock: focusBlockTarget,
    promptImage: (blockId) => {
      const existing = blockById(contentRef.current.blocks, blockId);
      setImageDialog({ blockId, url: existing?.src ?? "", alt: existing?.alt ?? "", title: "" });
    },
    promptImageCrop: (blockId) => setCropDialog({ blockId }),
    promptBookmark: (blockId) => setBookmarkDialog({ blockId, url: "", alt: "", title: "" }),
    promptFile,
    promptEmbed,
    editInlineEquation,
    editEquationBlock,
    editFootnote,
    toggleReminder,
    editReminder,
    footnoteNumbers,
    openMentionDoc: (docId, title) => void openMentionDoc(docId, title),
    openMentionUser,
    mention: handleMention,
    subpages,
    subpagesLoading,
    openSubpage,
    createSubpage: () => void createSubpage(),
    openSubpageSettings,
    openTocSettings,
    selectedBlockIds: new Set(blockSelection),
    foldedHeadingIds,
    toggleHeadingFold,
  };

  const setActiveBlockAlign = useCallback(
    (align: Align) => {
      const blockId = selectionRef.current?.blockId;
      if (!blockId) {
        notify("请先将光标放到要对齐的段落", "error");
        return;
      }
      changeBlock(blockId, { align });
    },
    [changeBlock, notify],
  );

  // -------------------------------------------------------------------- render
  if (loading) {
    return (
      <div className="office-editor doc-editor" data-testid="docs-editor">
        <div className="office-loading" role="status">
          <span className="office-spinner" aria-hidden />
          正在打开文档…
        </div>
      </div>
    );
  }

  if (loadError || !item) {
    return (
      <div className="office-editor doc-editor" data-testid="docs-editor">
        <div className="office-empty">
          <span className="office-empty-icon">📄</span>
          <strong>无法打开这篇文档</strong>
          <p>{loadError ?? "文档不存在或已被删除。"}</p>
          <button type="button" className="office-btn" onClick={onClose}>
            ← 返回文档列表
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`office-editor doc-editor${readMode ? " doc-read-mode" : ""}`}
      data-testid="docs-editor"
      data-read-mode={readMode ? "1" : "0"}
      ref={editorRootRef}
      tabIndex={-1}
      onKeyDownCapture={onRootKeyDownCapture}
      onMouseDownCapture={handleBlockSelectMouseDown}
      onClickCapture={handleFormatPainterClick}
      style={pageStyleVars(page)}
    >
      {/* 打印 @page 随页面设置变化（纸张/方向/页边距）；屏幕样式由 docs.css 的 CSS 变量控制画布宽度。 */}
      <style>{pagePrintCss(page)}</style>
      {/* Batch 15：页码开关 / 起始页的打印覆盖规则（无额外设置时为空串）。 */}
      <style>{printSetupCss}</style>
      <header className="doc-topbar">
        <button type="button" className="office-btn ghost" onClick={() => void backToList()} title="返回文档列表">
          ← 返回
        </button>
        <div className="doc-topbar-title">
          <span className="doc-topbar-sep" aria-hidden>
            /
          </span>
          <span className="doc-topbar-name" title={title}>
            {title || "未命名文档"}
          </span>
        </div>
        {readMode ? (
          <span
            className={`doc-read-badge${locked ? " locked" : ""}`}
            data-testid="docs-readonly-badge"
            data-locked={locked ? "1" : "0"}
            role="status"
            title={readBadge.title}
          >
            {locked ? "🔒 " : "👁 "}
            {readBadge.text}
          </span>
        ) : (
          <>
            <span
              className={`office-save-state doc-save-state ${saveState}`}
              data-testid="docs-save-state"
              role="status"
              aria-live="polite"
              title={saveState === "error" ? "点击重试保存" : undefined}
              onClick={() => {
                if (saveState === "error") void flushSave(true);
              }}
            >
              {SAVE_LABEL[saveState]}
            </span>
            <span className="doc-revision" data-testid="docs-revision" title={`当前版本：${revision}`}>
              {formatRevision(revision)}
            </span>
          </>
        )}
        <div className="doc-topbar-actions">
          <button
            type="button"
            className={`office-btn ghost doc-read-mode-entry${readMode ? " active" : ""}`}
            data-testid="docs-read-mode"
            aria-pressed={readMode}
            title={readMode ? "退出阅读态，返回编辑（Esc）" : "阅读态：只读预览正文，隐藏编辑工具条与评论输入（Esc 退出）"}
            onClick={() => toggleReadMode()}
          >
            {readModeToggleLabel(readMode)}
          </button>
          {!readMode ? (
            <>
          <button
            type="button"
            className="office-btn ghost icon"
            title={starred ? "取消收藏" : "收藏"}
            aria-label={starred ? "取消收藏" : "收藏"}
            onClick={() => void toggleStar()}
          >
            <span className={starred ? "office-star" : ""}>{starred ? "★" : "☆"}</span>
          </button>
          <button
            type="button"
            className="office-btn ghost icon doc-new-subpage"
            data-testid="docs-new-subpage"
            title="新建子页面（在当前文档下创建子页面）"
            aria-label="新建子页面"
            disabled={creatingSubpage}
            onClick={() => void createSubpage()}
          >
            🗂＋
          </button>
            </>
          ) : null}
          <button
            type="button"
            className={`office-btn ghost icon ${panel === "outline" ? "active" : ""}`}
            data-testid="docs-outline-toggle"
            title="文档大纲"
            aria-label="文档大纲"
            onClick={() => setPanel(panel === "outline" ? null : "outline")}
          >
            📑
          </button>
          {!readMode ? (
            <>
          <button
            type="button"
            className={`office-btn ghost icon ${panel === "comments" ? "active" : ""}`}
            data-testid="docs-comments"
            title="评论"
            aria-label="评论"
            onClick={() => setPanel(panel === "comments" ? null : "comments")}
          >
            💬{flattenComments(comments).filter((comment) => !comment.resolved).length ? <span className="doc-badge">{flattenComments(comments).filter((comment) => !comment.resolved).length}</span> : null}
          </button>
          <button
            type="button"
            className={`office-btn ghost icon ${panel === "versions" ? "active" : ""}`}
            data-testid="docs-versions"
            title="版本历史"
            aria-label="版本历史"
            onClick={() => setPanel(panel === "versions" ? null : "versions")}
          >
            🕘
          </button>
          <button
            type="button"
            className={`office-btn ghost icon ${pageMenu ? "active" : ""}`}
            data-testid="docs-page-setup"
            title={`页面设置（${pageLabel(page)}）`}
            aria-label="页面设置"
            onClick={() => {
              setExportMenu(false);
              setPageMenu((value) => !value);
            }}
          >
            📐
          </button>
          <button
            type="button"
            className={`office-btn ghost icon ${locked ? "active" : ""}`}
            data-testid="docs-lock-toggle"
            title={locked ? "文档已锁定（正文只读）· 点击解锁" : "锁定文档（防止误改，正文进入只读）"}
            aria-label={locked ? "解锁文档" : "锁定文档"}
            aria-pressed={locked}
            onClick={handleLockToggle}
          >
            {locked ? "🔒" : "🔓"}
          </button>
          <button
            type="button"
            className="office-btn ghost icon"
            data-testid="docs-shortcuts-toggle"
            title="键盘快捷键（?）"
            aria-label="键盘快捷键"
            onClick={() => setShortcutsOpen(true)}
          >
            ⌨
          </button>
            </>
          ) : null}
          {/* Batch 12：进入全屏演示（先 flush 保存当前文档；演示中只读、不写库）。 */}
          <button
            type="button"
            className="office-btn ghost doc-present-entry"
            data-testid="docs-present"
            title="演示文档（全屏分页放映；进入前会先保存当前文档）"
            aria-label="演示文档"
            onClick={() => void openPresent()}
          >
            ▶ 演示
          </button>
          <button
            type="button"
            className="office-btn ghost icon"
            data-testid="docs-print"
            title="打印 / 另存为 PDF（在打印对话框的「目标」中选择「另存为 PDF」即可）"
            aria-label="打印或另存为 PDF"
            onClick={() => {
              setExportMenu(false);
              setPanel(null);
              window.print();
            }}
          >
            🖨
          </button>
          <span className="doc-topbar-divider" aria-hidden />
          <button
            type="button"
            className="office-btn"
            data-testid="docs-export-md"
            title="导出 Markdown"
            onClick={() => void exportDoc("md")}
          >
            导出 MD
          </button>
          <button
            type="button"
            className="office-btn ghost icon"
            title="导出为 HTML / Word"
            aria-label="更多导出格式"
            onClick={() => setExportMenu((value) => !value)}
          >
            ▾
          </button>
          {!readMode ? (
            <button
              type="button"
              className="office-btn ghost icon danger"
              title="移入回收站"
              aria-label="移入回收站"
              onClick={() => setTrashConfirm(true)}
            >
              🗑
            </button>
          ) : null}
        </div>
      </header>

      {!readMode ? (
      <div className="doc-formatbar" role="toolbar" aria-label="行内格式">
        <div className="doc-format-group">
          <select
            className="doc-fontsize-select"
            data-testid="docs-font-size"
            aria-label="字号"
            title="选中文字字号"
            disabled={!canFormat}
            value={typeof activeMarks.fontSize === "number" ? String(activeMarks.fontSize) : ""}
            onChange={(event) => {
              const v = event.target.value;
              applyFormat({ kind: "fontSize", value: v ? Number(v) : null });
            }}
          >
            <option value="">默认字号</option>
            {FONT_SIZE_OPTIONS.map((sz) => (
              <option key={sz} value={sz}>
                {sz}px
              </option>
            ))}
          </select>
          {(
            [
              ["bold", "B", "加粗（Ctrl/⌘ + B）", "bold"],
              ["italic", "I", "斜体（Ctrl/⌘ + I）", "italic"],
              ["underline", "U", "下划线（Ctrl/⌘ + U）", "underline"],
              ["strike", "S", "删除线（Ctrl/⌘ + Shift + X）", "strike"],
              ["code", "</>", "行内代码（Ctrl/⌘ + E）", "code"],
              ["highlight", "高亮", "高亮（Ctrl/⌘ + Shift + H）", "highlight"],
            ] as const
          ).map(([kind, label, title, mark]) => (
            <button
              key={kind}
              type="button"
              className={`doc-format-btn ${activeMarks[mark] ? "active" : ""}`}
              title={title}
              aria-label={title}
              disabled={!canFormat}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => applyFormat({ kind })}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className={`doc-format-btn ${activeMarks.color ? "active" : ""}`}
            title="文字颜色"
            aria-label="文字颜色"
            disabled={!canFormat}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setColorMenu(colorMenu === "color" ? null : "color")}
          >
            A<span className="doc-format-caret">▾</span>
          </button>
          <button
            type="button"
            className={`doc-format-btn ${activeMarks.bg ? "active" : ""}`}
            title="背景色"
            aria-label="背景色"
            disabled={!canFormat}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setColorMenu(colorMenu === "bg" ? null : "bg")}
          >
            <span className="doc-format-swatch" aria-hidden />▾
          </button>
          <button
            type="button"
            className={`doc-format-btn ${activeMarks.link ? "active" : ""}`}
            title="插入链接"
            aria-label="插入链接"
            disabled={!canFormat}
            onMouseDown={(event) => event.preventDefault()}
            onClick={openLinkDialog}
          >
            🔗
          </button>
          <button
            type="button"
            className="doc-format-btn doc-format-equation"
            data-testid="doc-inline-equation"
            title="插入行内公式（KaTeX）"
            aria-label="插入行内公式"
            disabled={!canFormat}
            onMouseDown={(event) => event.preventDefault()}
            onClick={openInsertInlineEquation}
          >
            Σ
          </button>
          <button
            type="button"
            className="doc-format-btn"
            data-testid="doc-footnote"
            title="插入脚注（正文显示上标，文档末尾自动生成脚注区）"
            aria-label="插入脚注"
            disabled={!canFormat}
            onMouseDown={(event) => event.preventDefault()}
            onClick={openInsertFootnote}
          >
            ¹
          </button>
          <button
            type="button"
            className="doc-format-btn doc-ai-btn"
            data-testid="docs-ai-toggle"
            title="AI 写作助手（总结要点 / 继续写作 / 润色 / 翻译 / 生成大纲 / 改写 / 整篇翻译）"
            aria-label="AI 写作助手"
            onMouseDown={(event) => event.preventDefault()}
            onClick={openAiPanel}
          >
            ✨ AI
          </button>
          <button
            type="button"
            className="doc-format-btn doc-ask-btn"
            data-testid="docs-ask-toggle"
            title="与文档对话（Ask AI）：基于文档内容 / 选中内容问答，回答可插入正文"
            aria-label="与文档对话"
            onMouseDown={(event) => event.preventDefault()}
            onClick={openAskPanel}
          >
            💬 问 AI
          </button>
          <button
            type="button"
            className={`doc-format-btn doc-format-painter ${formatPainter ? "active" : ""}`}
            data-testid="docs-format-painter"
            title="格式刷：复制选中文字/块的格式，再点目标块应用（Esc 取消）"
            aria-label="格式刷"
            aria-pressed={formatPainter ? true : false}
            onMouseDown={(event) => event.preventDefault()}
            onClick={toggleFormatPainter}
          >
            🖌
          </button>
        </div>
        <div className="doc-format-group">
          {(
            [
              ["left", "⇤", "左对齐"],
              ["center", "↔", "居中对齐"],
              ["right", "⇥", "右对齐"],
              ["justify", "≡", "两端对齐"],
            ] as const
          ).map(([al, iconChar, label]) => (
            <button
              key={al}
              type="button"
              className={`doc-format-btn ${(activeBlock?.align ?? "left") === al ? "active" : ""}`}
              data-testid={`docs-align-${al}`}
              title={label}
              aria-label={label}
              disabled={!activeBlock}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setActiveBlockAlign(al)}
            >
              {iconChar}
            </button>
          ))}
        </div>
        <div className="doc-format-group">
          <button
            type="button"
            className="doc-format-btn"
            title="撤销（Ctrl/⌘ + Z）"
            aria-label="撤销"
            onMouseDown={(event) => event.preventDefault()}
            onClick={undo}
          >
            ↺
          </button>
          <button
            type="button"
            className="doc-format-btn"
            title="重做（Ctrl/⌘ + Shift + Z）"
            aria-label="重做"
            onMouseDown={(event) => event.preventDefault()}
            onClick={redo}
          >
            ↻
          </button>
        </div>
        <span className="office-toolbar-spacer" />
        {formatPainter ? (
          <span
            className="doc-format-painter-active"
            data-testid="docs-format-painter-active"
            role="status"
            title="连续应用格式，Esc 或再次点击格式刷取消"
          >
            🖌 格式刷已启用 · 点击目标块应用 · Esc 取消
          </span>
        ) : null}
        {selection ? (
          <span className="doc-format-hint">
            {selection.start === selection.end ? "选择文字以设置格式" : `已选中 ${selection.end - selection.start} 个字符`}
          </span>
        ) : (
          <span className="doc-format-hint">输入 / 插入内容 · 拖动手柄排序 · Tab 调整缩进 · Ctrl/⌘+F 查找</span>
        )}
        <button
          type="button"
          className="doc-format-btn doc-smart-format-btn"
          data-testid="docs-smart-format"
          title="智能排版：合并连续空行、删除空标题、清理空格、修正列表缩进（先预览后应用，可撤销）"
          aria-label="智能排版"
          disabled={locked}
          onMouseDown={(event) => event.preventDefault()}
          onClick={openSmartFormat}
        >
          排版
        </button>
        <button
          type="button"
          className={`doc-format-btn doc-find-toggle ${findOpen ? "active" : ""}`}
          data-testid="docs-find-toggle"
          title="查找 / 替换（Ctrl/⌘ + F）"
          aria-label="查找替换"
          onClick={() => (findOpen ? closeFind() : openFind())}
        >
          🔍
        </button>
      </div>
      ) : null}

      {/* 隐藏的文件选择器：文件块「上传」按钮触发；选择后走 /api/office/uploads/file。 */}
      <input
        ref={fileInputRef}
        type="file"
        className="doc-file-input"
        data-testid="docs-file-input"
        accept=".pdf,.docx,.xlsx,.pptx,.zip,.txt,.csv,.md,.png,.jpg,.jpeg,.gif,.webp"
        onChange={(event) => void handleFilePicked(event.target.files?.[0])}
      />

      {!readMode && findOpen ? (
        <div
          className="doc-find"
          data-testid="docs-find"
          role="search"
          aria-label="文档内查找替换"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              closeFind();
            } else if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
              event.preventDefault();
              goToMatch(findIndex + (event.shiftKey ? -1 : 1));
            }
          }}
        >
          <span className="doc-find-icon" aria-hidden>
            🔍
          </span>
          <input
            ref={findInputRef}
            className="doc-find-input"
            data-testid="docs-find-input"
            placeholder="查找…"
            aria-label="查找内容"
            value={findQuery}
            onChange={(event) => setFindQuery(event.target.value)}
          />
          <span className="doc-find-count" data-testid="docs-find-count">
            {findQuery.trim() ? `${findMatchesList.length ? Math.min(findIndex + 1, findMatchesList.length) : 0} / ${findMatchesList.length}` : ""}
          </span>
          <button
            type="button"
            className="doc-mini-btn"
            data-testid="docs-find-prev"
            title="上一个（Shift + Enter）"
            aria-label="上一个命中"
            disabled={!findMatchesList.length}
            onClick={() => goToMatch(findIndex - 1)}
          >
            ↑
          </button>
          <button
            type="button"
            className="doc-mini-btn"
            data-testid="docs-find-next"
            title="下一个（Enter）"
            aria-label="下一个命中"
            disabled={!findMatchesList.length}
            onClick={() => goToMatch(findIndex + 1)}
          >
            ↓
          </button>
          <span className="doc-table-divider" aria-hidden />
          <input
            className="doc-find-input doc-find-replace-input"
            data-testid="docs-find-replace-input"
            placeholder="替换为…"
            aria-label="替换内容"
            value={findReplacement}
            onChange={(event) => setFindReplacement(event.target.value)}
          />
          <button
            type="button"
            className="doc-mini-btn"
            data-testid="docs-find-replace"
            title="替换当前命中"
            disabled={!activeFindMatch}
            onClick={replaceCurrentMatch}
          >
            替换
          </button>
          <button
            type="button"
            className="doc-mini-btn"
            data-testid="docs-find-replace-all"
            title="替换全部命中"
            disabled={!findMatchesList.length}
            onClick={replaceAllMatches}
          >
            全部替换
          </button>
          <button
            type="button"
            className="doc-mini-btn"
            data-testid="docs-find-close"
            title="关闭（Esc）"
            aria-label="关闭查找"
            onClick={closeFind}
          >
            ✕
          </button>
        </div>
      ) : null}

      {readMode ? (
        <div className="doc-read-notice" data-testid="docs-read-notice" role="status">
          <span className="doc-read-notice-icon" aria-hidden>
            👁
          </span>
          <span>{readNotice}</span>
          <span className="doc-read-notice-actions">
            <button
              type="button"
              className="office-btn"
              data-testid="docs-read-mode-exit"
              onClick={() => toggleReadMode(false)}
            >
              ✏ 返回编辑
            </button>
          </span>
        </div>
      ) : null}

      {!readMode && item.trashed ? (
        <div className="doc-trash-banner" role="status">
          <span>🗑 这篇文档在回收站中，修改会正常保存。</span>
          <span className="doc-trash-banner-actions">
            <button type="button" className="office-btn" onClick={() => void restoreFromTrash()}>
              恢复
            </button>
            <button type="button" className="office-btn danger" onClick={() => setTrashConfirm(true)}>
              移入回收站?
            </button>
          </span>
        </div>
      ) : null}

      {!readMode && locked ? (
        <div className="doc-locked-banner" data-testid="docs-locked-banner" role="status">
          <span>🔒 文档已锁定：正文只读（禁止编辑 / 拖动 / 删除），评论、版本、导出与复制仍可用。</span>
          <span className="doc-locked-banner-actions">
            <button type="button" className="office-btn" data-testid="docs-unlock" onClick={() => setUnlockConfirm(true)}>
              解锁
            </button>
          </span>
        </div>
      ) : null}

      <div className="doc-editor-body">
        {!readMode && blockSelection.length ? (
          <div
            className="doc-block-selection-bar"
            data-testid="docs-block-selection-bar"
            role="toolbar"
            aria-label="块批量操作"
          >
            <span className="doc-block-selection-count" data-testid="docs-block-selection-count">
              已选 {blockSelection.length} 个块
            </span>
            <span className="doc-block-selection-sep" aria-hidden />
            <button type="button" className="doc-mini-btn" data-testid="docs-block-selection-copy" title="复制选中块（Ctrl/⌘+C）" onClick={() => copySelectedBlocks("copy")}>
              复制
            </button>
            <button type="button" className="doc-mini-btn" data-testid="docs-block-selection-cut" title="剪切选中块（Ctrl/⌘+X）" onClick={() => copySelectedBlocks("cut")}>
              剪切
            </button>
            <button
              type="button"
              className="doc-mini-btn"
              data-testid="docs-block-selection-paste"
              title="粘贴内部剪贴板（Ctrl/⌘+V）"
              disabled={!blockClipboard?.blocks.length}
              onClick={pasteClipboardBlocks}
            >
              粘贴
            </button>
            <span className="doc-block-selection-sep" aria-hidden />
            <button type="button" className="doc-mini-btn" data-testid="docs-block-selection-indent" title="增加缩进（Tab）" onClick={() => indentSelectedBlocks(1)}>
              缩进 +
            </button>
            <button type="button" className="doc-mini-btn" data-testid="docs-block-selection-outdent" title="减少缩进（Shift+Tab）" onClick={() => indentSelectedBlocks(-1)}>
              缩进 −
            </button>
            <span className="doc-block-selection-sep" aria-hidden />
            {BATCH_CONVERT_TYPES.map((type) => (
              <button
                key={type}
                type="button"
                className="doc-mini-btn"
                data-testid={`docs-block-selection-convert-${type}`}
                title={`批量转换为${BLOCK_TYPE_LABEL[type] ?? type}`}
                onClick={() => convertSelectedBlocks(type)}
              >
                {BLOCK_TYPE_LABEL[type] ?? type}
              </button>
            ))}
            <span className="doc-block-selection-sep" aria-hidden />
            <button type="button" className="doc-mini-btn danger" data-testid="docs-block-selection-delete" title="删除选中块（Delete）" onClick={deleteSelectedBlocks}>
              删除
            </button>
            <button type="button" className="doc-mini-btn" data-testid="docs-block-selection-clear" title="取消多选（Esc）" onClick={clearBlockSelection}>
              取消
            </button>
          </div>
        ) : null}
        <div
          className="doc-canvas"
          ref={canvasRef}
          onClick={() => {
            setSlash(null);
            setInfoPopoverOpen(false);
          }}
          onDragOver={(event) => {
            if (locked || readMode) return;
            if (Array.from(event.dataTransfer?.types ?? []).includes("Files")) {
              event.preventDefault();
            }
          }}
          onDrop={(event) => {
            if (locked || readMode) return;
            const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
              /^image\/(png|jpe?g|webp|gif)$/i.test(f.type),
            );
            if (!files.length) return;
            event.preventDefault();
            const targetEl = (event.target as HTMLElement | null)?.closest?.("[data-block-id]");
            const afterId =
              targetEl?.getAttribute("data-block-id") ??
              contentRef.current.blocks[contentRef.current.blocks.length - 1]?.id ??
              "";
            for (const f of files) void pasteImageFile(afterId, f);
          }}
        >
          {!readMode && findOpen ? (
            <FindHighlightLayer
              canvasRef={canvasRef}
              matches={findMatchesList}
              activeIndex={findIndex}
              contentKey={findMatchesList.length}
            />
          ) : null}
          {cover ? (
            <div className="doc-cover" data-testid="doc-cover" style={coverBackgroundStyle(cover)} />
          ) : null}
          {readMode ? (
            <div
              className={`doc-read-title-row ${iconPosition === "top" ? "doc-icon-top" : ""}`}
              data-testid="docs-read-title"
            >
              <span className={`doc-icon-btn doc-icon-size-${iconSize} doc-read-icon`} aria-hidden>
                {icon ?? "📄"}
              </span>
              <h1 className="doc-read-title">{title || "未命名文档"}</h1>
              {translatedFrom ? (
                <span className="doc-translated-chip" title={translatedFromDescription(content) ?? "AI 整篇翻译生成的副本"}>
                  {TRANSLATED_BADGE_LABEL} · {translateTargetLabel(translatedFrom.target)}
                </span>
              ) : null}
            </div>
          ) : (
          <div className={`doc-title-row ${iconPosition === "top" ? "doc-icon-top" : ""}`}>
            <button
              type="button"
              className={`doc-icon-btn doc-icon-size-${iconSize}`}
              data-testid="docs-icon-toggle"
              title="修改图标"
              aria-label="修改图标"
              onClick={() => {
                setCoverPicker(false);
                setIconMenu((value) => !value);
              }}
            >
              {icon ?? "📄"}
            </button>
            <input
              className="doc-title-input"
              data-testid="docs-title"
              value={title}
              placeholder="未命名文档"
              aria-label="文档标题"
              readOnly={locked}
              onChange={(event) => changeTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.blur();
                  const first = content.blocks[0];
                  if (first) focusBlockTarget(first.id, "start");
                }
              }}
              onBlur={() => void flushMeta()}
            />
            <button
              type="button"
              className="office-btn ghost doc-cover-btn"
              data-testid="docs-cover-toggle"
              title={cover ? "更换 / 移除封面" : "添加封面"}
              onClick={() => {
                setIconMenu(false);
                setCoverPicker((value) => !value);
              }}
            >
              {cover ? "更换封面" : "添加封面"}
            </button>
            {translatedFrom ? (
              <button
                type="button"
                className="doc-translated-chip"
                data-testid="doc-translated-chip"
                title={translatedFromDescription(content) ?? "AI 整篇翻译生成的副本"}
                onClick={() => void openMentionDoc(translatedFrom.sourceDocId)}
              >
                {TRANSLATED_BADGE_LABEL} · {translateTargetLabel(translatedFrom.target)}
              </button>
            ) : null}
          </div>
          )}
          <div className={`doc-blocks ${content.blocks.length ? "" : "empty"}${locked ? " doc-blocks-locked" : ""}${readMode ? " doc-blocks-read" : ""}`} data-testid="docs-blocks">
            {readMode ? (
              <StaticBlocks
                blocks={content.blocks}
                commentBridge={{ pins: imagePinMap, flash: imageFlash, open: () => readModeCommentOpen() }}
                tocEntries={tocEntries}
              />
            ) : locked ? (
              <StaticBlocks
                blocks={content.blocks}
                commentBridge={{ pins: imagePinMap, flash: imageFlash, open: openImageComment }}
              />
            ) : (
              <BlockList blocks={content.blocks} bridge={bridge} />
            )}
          </div>
          {footnoteNumbers.list.length ? (
            <section className="doc-footnotes" data-testid="docs-footnotes" aria-label="脚注">
              <div className="doc-footnotes-title">脚注</div>
              <ol className="doc-footnotes-list">
                {footnoteNumbers.list.map((footnote) => (
                  <li key={footnote.id} value={footnote.number} data-testid="docs-footnote-item" data-footnote-id={footnote.id}>
                    <span className="doc-footnote-text">{footnote.text}</span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
          {!readMode && hiddenSubpageBlocks.length ? (
            <div className="doc-subpages-hidden" data-testid="doc-subpages-hidden">
              <span>🗂 {hiddenSubpageBlocks.length} 个子页面列表块因「没有子页面时隐藏」未显示。</span>
              <button
                type="button"
                className="office-btn ghost"
                data-testid="doc-subpages-hidden-restore"
                onClick={(event) => openSubpageSettings(hiddenSubpageBlocks[0]!.id, event.currentTarget)}
              >
                恢复显示
              </button>
            </div>
          ) : null}
          <footer className="doc-footer">
            <span>{stats.words} 字</span>
            <span>{stats.chars} 字符</span>
            <span>{stats.blocks} 块</span>
            <span>预计阅读 {stats.words ? Math.max(1, Math.ceil(stats.words / 300)) : 0} 分钟</span>
            <span className="doc-footer-sep" aria-hidden>
              ·
            </span>
            <span>更新于 {new Date(item.updatedAt).toLocaleString("zh-CN", { hour12: false })}</span>
            <button
              type="button"
              className="doc-mini-btn doc-footer-info-btn"
              data-testid="docs-info-toggle"
              title="查看文档统计与元信息"
              onClick={(event) => {
                event.stopPropagation();
                setInfoPopoverOpen((v) => !v);
              }}
            >
              ⓘ 文档信息
            </button>
            {fileUploading ? <span className="doc-footer-uploading">附件上传中…</span> : null}
            {infoPopoverOpen ? (
              <div
                className="doc-info-popover"
                data-testid="docs-info-popover"
                role="dialog"
                aria-label="文档详细信息"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="doc-info-popover-title">文档统计与信息</div>
                <dl className="doc-info-grid">
                  <div>
                    <dt>字数（词/汉字）</dt>
                    <dd>{stats.words}</dd>
                  </div>
                  <div>
                    <dt>非空字符数</dt>
                    <dd>{stats.chars}</dd>
                  </div>
                  <div>
                    <dt>内容块数</dt>
                    <dd>{stats.blocks}</dd>
                  </div>
                  <div>
                    <dt>预计阅读</dt>
                    <dd>{stats.words ? Math.max(1, Math.ceil(stats.words / 300)) : 0} 分钟</dd>
                  </div>
                  <div>
                    <dt>评论数</dt>
                    <dd>{flattenComments(comments).length}</dd>
                  </div>
                  <div>
                    <dt>当前版本</dt>
                    <dd>{formatRevision(revision)}</dd>
                  </div>
                  <div className="wide">
                    <dt>创建时间</dt>
                    <dd>{new Date(item.createdAt).toLocaleString("zh-CN", { hour12: false })}</dd>
                  </div>
                  <div className="wide">
                    <dt>最近更新</dt>
                    <dd>{new Date(item.updatedAt).toLocaleString("zh-CN", { hour12: false })}</dd>
                  </div>
                </dl>
              </div>
            ) : null}
          </footer>
        </div>

        {!readMode && panel === "comments" ? (
          <CommentsPanel
            docId={id}
            content={content}
            selectionBlockId={commentAnchor ?? selection?.blockId ?? null}
            selectionQuoteText={commentQuoteText}
            notify={notify}
            onClose={() => {
              setPanel(null);
              setCommentAnchor(null);
              setCommentQuoteText(null);
              setCommentHighlight(null);
            }}
            onCommentsChanged={handleCommentsChanged}
            onLocate={(blockId) => focusBlockTarget(blockId, "start")}
            onLocateAnchor={locateImageComment}
            highlightId={commentHighlight}
            refreshToken={commentsRefresh}
            onRevision={applyRevision}
            onOpenDoc={openMentionDoc}
          />
        ) : null}
        {!readMode && panel === "versions" ? (
          <VersionsPanel
            docId={id}
            notify={notify}
            onClose={() => {
              setPanel(null);
              setCommentAnchor(null);
            }}
            onRestored={() => void load()}
            onRevision={applyRevision}
          />
        ) : null}
        {panel === "outline" ? (
          <OutlinePanel
            content={content}
            onLocate={scrollToBlock}
            onClose={() => setPanel(null)}
          />
        ) : null}
      </div>

      {iconMenu ? (
        <FloatingMenu x={Math.max(12, (document.querySelector(".doc-icon-btn") as HTMLElement)?.getBoundingClientRect().left ?? 60)} y={90} onClose={() => setIconMenu(false)} className="doc-icon-menu">
          <EmojiPicker
            active={icon}
            onPick={pickIcon}
            onRemove={icon ? removeIcon : undefined}
            size={iconSize}
            onSizeChange={changeIconSize}
            position={iconPosition}
            onPositionChange={changeIconPosition}
          />
        </FloatingMenu>
      ) : null}

      {coverPicker ? (
        <Modal title="设置封面" onClose={() => setCoverPicker(false)} width={620}>
          <CoverPicker active={cover} onPick={pickCover} notify={notify} onClose={() => setCoverPicker(false)} />
        </Modal>
      ) : null}

      {cropDialog
        ? (() => {
            const cropBlock = blockById(content.blocks, cropDialog.blockId);
            if (!cropBlock) return null;
            return (
              <Modal title="裁剪图片" onClose={() => setCropDialog(null)} width={620}>
                <ImageCropDialog
                  block={cropBlock}
                  onClose={() => setCropDialog(null)}
                  onApply={(crop: ImageCrop | undefined, mask: ImageMask) => {
                    changeBlock(cropDialog.blockId, { crop, mask });
                    setCropDialog(null);
                    notify(crop ? `已裁剪图片（${imageCropLabel(crop)}）` : "已重置图片裁剪");
                  }}
                />
              </Modal>
            );
          })()
        : null}

      {unlockConfirm ? (
        <ConfirmDialog
          title="解锁文档"
          confirmText="解锁"
          message={`确定要解锁《${title || "未命名文档"}》吗？解锁后正文将恢复可编辑（其他人/Agent 也可以修改内容）。`}
          onClose={() => setUnlockConfirm(false)}
          onConfirm={confirmUnlock}
        />
      ) : null}

      {footnoteDialog ? (
        <Modal title={footnoteDialog.mode === "insert" ? "插入脚注" : "编辑脚注"} onClose={() => setFootnoteDialog(null)} width={540}>
          <div className="doc-dialog-form" data-testid="doc-footnote-dialog">
            <FootnoteForm
              initialText={footnoteDialog.mode === "edit" ? footnoteDialog.footnote.text : ""}
              allowDelete={footnoteDialog.mode === "edit"}
              onSubmit={submitFootnote}
              onDelete={deleteFootnote}
              onClose={() => setFootnoteDialog(null)}
            />
          </div>
        </Modal>
      ) : null}

      {reminderDialog ? (
        <Modal title={reminderDialog.mode === "insert" ? "插入日期提醒" : "编辑日期提醒"} onClose={() => setReminderDialog(null)} width={540}>
          <div className="doc-dialog-form" data-testid="doc-reminder-dialog">
            <ReminderForm
              initialAt={reminderDialog.mode === "edit" ? reminderDialog.reminder.at : defaultReminderAt()}
              initialText={reminderDialog.mode === "edit" ? reminderDialog.reminder.text ?? "" : ""}
              allowDelete={reminderDialog.mode === "edit"}
              onSubmit={submitReminder}
              onDelete={deleteReminder}
              onClose={() => setReminderDialog(null)}
            />
          </div>
        </Modal>
      ) : null}

      {aiOpen ? (
        <Modal title="AI 写作助手" onClose={() => setAiOpen(false)} width={760}>
          <div className="doc-ai-panel" data-testid="docs-ai">
            <div className="doc-ai-actions" role="group" aria-label="AI 动作">
              {DOCS_AI_ACTION_OPTIONS.map((option) => {
                // Batch 8：改写必须有选区；其余动作始终可用（loading 时全部禁用）。
                const needsSelection = option.action === "rewrite" && !aiSelection;
                return (
                  <button
                    key={option.action}
                    type="button"
                    className="office-btn doc-ai-action"
                    data-testid={`docs-ai-${option.action}`}
                    title={needsSelection ? "改写需要先在正文选中文字" : option.hint}
                    disabled={aiLoading || needsSelection}
                    onClick={() => void runAi(option.action)}
                  >
                    <span className="doc-ai-action-icon" aria-hidden>
                      {option.icon}
                    </span>
                    {option.label}
                  </button>
                );
              })}
            </div>
            <label className="office-field">
              <span>可选指令（例如「更正式一点」「控制在 200 字以内」）</span>
              <input
                className="office-input"
                data-testid="docs-ai-instruction"
                value={aiInstruction}
                maxLength={MAX_AI_INSTRUCTION}
                placeholder="告诉 AI 你的额外要求（可留空）"
                onChange={(event) => setAiInstruction(event.target.value)}
              />
            </label>
            <p className="doc-ai-hint" data-testid="docs-ai-selection">
              {aiSelection
                ? `已带入选中文本（${aiSelection.text.length} 字符）：润色 / 翻译 / 改写将处理这段文字。`
                : "未选中文字：总结 / 续写 / 生成大纲使用整篇正文；润色 / 翻译默认处理整篇正文，改写需要先选中文字。"}
            </p>
            <div className="doc-translate-panel" data-testid="docs-translate-panel">
              <div className="doc-translate-head">
                <strong>整篇翻译生成副本</strong>
                <span>翻译整篇文档为新文档（保留标题 / 列表 / 表格 / 代码块等结构，原文保持不变）</span>
              </div>
              <div className="doc-translate-controls">
                <select
                  className="office-input"
                  data-testid="docs-translate-target"
                  value={translateTarget}
                  disabled={translateLoading}
                  onChange={(event) => setTranslateTarget(event.target.value as TranslateTargetChoice)}
                >
                  {TRANSLATE_TARGET_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <input
                  className="office-input"
                  data-testid="docs-translate-title"
                  value={translateTitle}
                  maxLength={MAX_TRANSLATE_TITLE}
                  placeholder="可选：译文标题（留空 = AI 翻译标题或原标题 + 语言后缀）"
                  disabled={translateLoading}
                  onChange={(event) => setTranslateTitle(event.target.value)}
                />
                <button
                  type="button"
                  className="office-btn primary"
                  data-testid="docs-translate"
                  disabled={translateLoading || aiLoading}
                  title="整篇翻译并生成新文档副本"
                  onClick={() => void runWholeDocTranslate()}
                >
                  {translateLoading ? "翻译中…" : "整篇翻译"}
                </button>
              </div>
              {translateLoading ? (
                <div className="doc-translate-loading" data-testid="docs-translate-loading" role="status">
                  <span className="office-spinner" aria-hidden />
                  正在翻译整篇文档并生成副本…（长文可能需要几十秒）
                </div>
              ) : null}
              {translateError ? (
                <div className="doc-translate-error" data-testid="docs-translate-error" role="alert">
                  {translateError}
                </div>
              ) : null}
            </div>
            {aiLoading ? (
              <div className="doc-ai-loading" data-testid="docs-ai-loading" role="status">
                <span className="office-spinner" aria-hidden />
                正在调用已配置的模型生成中…（通常需要几秒）
              </div>
            ) : null}
            {aiError ? (
              <div className="doc-ai-error" data-testid="docs-ai-error" role="alert">
                {aiError}
              </div>
            ) : null}
            {aiResult ? (
              <div className="doc-ai-result" data-testid="docs-ai-result">
                <div className="doc-ai-result-meta">
                  {DOCS_AI_ACTION_OPTIONS.find((option) => option.action === aiResult.action)?.label ?? aiResult.action} · 模型：
                  {aiResult.model}
                </div>
                <div
                  className="doc-ai-result-body"
                  data-testid="docs-ai-preview"
                  dangerouslySetInnerHTML={{ __html: renderAiMarkdownHtml(aiResult.text) }}
                />
              </div>
            ) : null}
            <div className="doc-ai-footer">
              <button
                type="button"
                className="office-btn primary"
                data-testid="docs-ai-insert"
                disabled={!aiResult || aiLoading || locked}
                title="把结果按 Markdown 解析成块，追加到文档末尾"
                onClick={insertAiResult}
              >
                插入到文末
              </button>
              <button
                type="button"
                className="office-btn"
                data-testid="docs-ai-replace"
                disabled={!aiResult || aiLoading || locked || !aiSelection}
                title={aiSelection ? "用结果替换打开面板时选中的文字" : "先在正文选中文字再打开 AI 面板"}
                onClick={replaceAiSelection}
              >
                替换选中内容
              </button>
              <button
                type="button"
                className="office-btn"
                data-testid="docs-ai-copy"
                disabled={!aiResult}
                onClick={() => void copyAiResult()}
              >
                复制
              </button>
              <button
                type="button"
                className="office-btn"
                data-testid="docs-ai-open-ask"
                title="打开「与文档对话」面板：基于整篇文档或选中内容问答"
                onClick={openAskFromAiPanel}
              >
                💬 与文档对话
              </button>
              <span className="office-toolbar-spacer" />
              <button type="button" className="office-btn ghost" data-testid="docs-ai-close" onClick={() => setAiOpen(false)}>
                关闭
              </button>
            </div>
          </div>
        </Modal>
      ) : null}

      {askOpen ? (
        <AskPanel
          selectionText={askSelection}
          messages={askMessages}
          input={askInput}
          busy={askLoading}
          error={askError}
          notice={askNotice}
          locked={locked}
          onInputChange={setAskInput}
          onSend={() => void sendAskQuestion()}
          onClose={() => {
            setAskOpen(false);
            setAskNotice(null);
          }}
          onClear={clearAskConversation}
          onClearSelection={() => setAskSelection("")}
          onCitationClick={locateAskCitation}
          onInsert={insertAskAnswer}
        />
      ) : null}

      {/* 划词悬浮工具栏（对标飞书文档：选中文字自动浮现行内样式、链接、划词评论与 AI 润色/翻译） */}
      {!readMode && !locked && selection && selection.start !== selection.end && selectionBubblePos && !slash ? (
        <div
          className="doc-selection-bubble"
          data-testid="docs-selection-bubble"
          role="toolbar"
          aria-label="划词快捷工具栏"
          style={{ left: selectionBubblePos.x, top: selectionBubblePos.y }}
          onMouseDown={(event) => {
            if (!(event.target instanceof HTMLSelectElement)) event.preventDefault();
          }}
        >
          <select
            className="doc-bubble-fontsize"
            aria-label="字号"
            value={typeof activeMarks.fontSize === "number" ? String(activeMarks.fontSize) : ""}
            onChange={(event) => {
              const v = event.target.value;
              applyFormat({ kind: "fontSize", value: v ? Number(v) : null });
            }}
          >
            <option value="">默认</option>
            {FONT_SIZE_OPTIONS.map((sz) => (
              <option key={sz} value={sz}>
                {sz}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={`doc-bubble-btn ${activeMarks.bold ? "active" : ""}`}
            title="加粗（Ctrl+B）"
            onClick={() => applyFormat({ kind: "bold" })}
          >
            <strong>B</strong>
          </button>
          <button
            type="button"
            className={`doc-bubble-btn ${activeMarks.italic ? "active" : ""}`}
            title="斜体（Ctrl+I）"
            onClick={() => applyFormat({ kind: "italic" })}
          >
            <em>I</em>
          </button>
          <button
            type="button"
            className={`doc-bubble-btn ${activeMarks.underline ? "active" : ""}`}
            title="下划线（Ctrl+U）"
            onClick={() => applyFormat({ kind: "underline" })}
          >
            <u>U</u>
          </button>
          <button
            type="button"
            className={`doc-bubble-btn ${activeMarks.strike ? "active" : ""}`}
            title="删除线（Ctrl+Shift+X）"
            onClick={() => applyFormat({ kind: "strike" })}
          >
            <s>S</s>
          </button>
          <button
            type="button"
            className={`doc-bubble-btn ${activeMarks.code ? "active" : ""}`}
            title="行内代码（Ctrl+E）"
            onClick={() => applyFormat({ kind: "code" })}
          >
            {"</>"}
          </button>
          <button
            type="button"
            className={`doc-bubble-btn ${activeMarks.highlight ? "active" : ""}`}
            title="荧光笔高亮"
            onClick={() => applyFormat({ kind: "highlight" })}
          >
            高亮
          </button>
          <button
            type="button"
            className="doc-bubble-btn"
            title="文字颜色"
            onClick={() => setColorMenu(colorMenu === "color" ? null : "color")}
          >
            A▾
          </button>
          <button
            type="button"
            className={`doc-bubble-btn ${activeMarks.link ? "active" : ""}`}
            title="插入链接（Ctrl+K）"
            onClick={openLinkDialog}
          >
            🔗
          </button>
          <span className="doc-bubble-sep" aria-hidden />
          <button
            type="button"
            className="doc-bubble-btn"
            data-testid="docs-bubble-comment"
            title="针对选中文字发表划词评论"
            onClick={openSelectionComment}
          >
            💬 评论
          </button>
          <button
            type="button"
            className="doc-bubble-btn accent"
            data-testid="docs-bubble-polish"
            title="AI 润色选中文字"
            onClick={() => void runQuickSelectionAi("polish")}
          >
            ✨ 润色
          </button>
          <button
            type="button"
            className="doc-bubble-btn"
            data-testid="docs-bubble-translate"
            title="AI 翻译选中文字"
            onClick={() => void runQuickSelectionAi("translate")}
          >
            🌐 翻译
          </button>
        </div>
      ) : null}

      {addMenu ? (
        <FloatingMenu x={addMenu.x} y={addMenu.y} onClose={() => setAddMenu(null)} className="doc-add-menu">
          <div className="doc-menu-search">
            <input
              className="office-input doc-menu-search-input"
              placeholder="搜索要插入的块（如：表格、流程图、目录）"
              aria-label="搜索块类型"
              value={addQuery}
              autoFocus
              onChange={(event) => setAddQuery(event.target.value)}
            />
          </div>
          {(!addQuery.trim() || "流程图 mermaid flowchart".includes(addQuery.trim().toLowerCase())) ? (
            <button type="button" className="office-menu-item" onClick={() => insertMenuBlock("code", undefined, "flowchart")}>
              <span className="doc-menu-icon" aria-hidden>⬡</span>
              流程图（Mermaid）
            </button>
          ) : null}
          {(!addQuery.trim() || "思维导图 脑图 mindmap".includes(addQuery.trim().toLowerCase())) ? (
            <button type="button" className="office-menu-item" onClick={() => insertMenuBlock("code", undefined, "mindmap")}>
              <span className="doc-menu-icon" aria-hidden>🌿</span>
              思维导图
            </button>
          ) : null}
          <div className="doc-menu-label">插入块</div>
          {BLOCK_TYPE_DEFS.filter(
            (definition) =>
              definition.type !== "heading" &&
              (!addQuery.trim() || `${definition.label} ${definition.type}`.toLowerCase().includes(addQuery.trim().toLowerCase())),
          ).map((definition) => (
            <button
              key={definition.type}
              type="button"
              className="office-menu-item"
              onClick={() => insertMenuBlock(definition.type)}
            >
              <span className="doc-menu-icon" aria-hidden>
                {definition.icon}
              </span>
              {definition.label}
            </button>
          ))}
          <div className="doc-menu-sep" />
          <div className="doc-menu-label">标题</div>
          {HEADING_LEVELS.filter(
            (level) => !addQuery.trim() || `标题 ${level} h${level} heading`.includes(addQuery.trim().toLowerCase()),
          ).map((level) => (
            <button key={level} type="button" className="office-menu-item" onClick={() => insertMenuBlock("heading", level)}>
              <span className="doc-menu-icon" aria-hidden>
                H{level}
              </span>
              标题 {level}
            </button>
          ))}
        </FloatingMenu>
      ) : null}

      {blockMenu && blockMenuActions ? (
        <FloatingMenu x={blockMenu.x} y={blockMenu.y} onClose={() => setBlockMenu(null)}>
          <button type="button" className="office-menu-item" onClick={() => doMoveBlock(-1)}>
            ↑ 上移
          </button>
          <button type="button" className="office-menu-item" onClick={() => doMoveBlock(1)}>
            ↓ 下移
          </button>
          <button type="button" className="office-menu-item" onClick={doDuplicateBlock}>
            ⧉ 复制块
          </button>
          <button type="button" className="office-menu-item" onClick={() => { setBlockMenu(null); openComments(blockMenu.blockId); }}>
            💬 评论此块
          </button>
          <button type="button" className="office-menu-item danger" onClick={doDeleteBlock}>
            🗑 删除块
          </button>
          <div className="office-menu-sep" />
          <div className="doc-menu-label">对齐方式</div>
          <div className="doc-convert-grid">
            {(
              [
                ["left", "⇤", "左对齐"],
                ["center", "↔", "居中"],
                ["right", "⇥", "右对齐"],
                ["justify", "≡", "两端对齐"],
              ] as const
            ).map(([al, ic, lb]) => (
              <button
                key={al}
                type="button"
                className={`doc-convert-btn ${(blockMenuActions.block.align ?? "left") === al ? "active" : ""}`}
                title={lb}
                onClick={() => {
                  setBlockMenu(null);
                  changeBlock(blockMenu.blockId, { align: al });
                }}
              >
                {ic}
              </button>
            ))}
          </div>
          <div className="doc-menu-label">转换为</div>
          <div className="doc-convert-grid">
            {BLOCK_TYPE_DEFS.map((definition) => (
              <button
                key={definition.type}
                type="button"
                className={`doc-convert-btn ${blockMenuActions.block.type === definition.type ? "active" : ""}`}
                onClick={() => {
                  setBlockMenu(null);
                  convertBlockLocal(blockMenu.blockId, definition.type);
                }}
                title={`转换为${definition.label}`}
              >
                {definition.icon}
              </button>
            ))}
          </div>
          {blockMenuActions.block.type === "quote_container" ? (
            <>
              <div className="doc-menu-label">引用容器样式</div>
              <div className="doc-quote-style-grid">
                {QUOTE_CONTAINER_STYLES.map((quoteStyle) => (
                  <button
                    key={quoteStyle}
                    type="button"
                    className={`doc-quote-style-btn style-${quoteStyle} ${
                      quoteContainerStyleOf(blockMenuActions.block) === quoteStyle ? "active" : ""
                    }`}
                    data-testid={`docs-quote-style-${quoteStyle}`}
                    title={QUOTE_CONTAINER_STYLE_HINTS[quoteStyle]}
                    aria-pressed={quoteContainerStyleOf(blockMenuActions.block) === quoteStyle}
                    onClick={() => {
                      setBlockMenu(null);
                      changeQuoteContainerStyle(blockMenu.blockId, quoteStyle);
                    }}
                  >
                    {QUOTE_CONTAINER_STYLE_LABELS[quoteStyle]}
                  </button>
                ))}
              </div>
            </>
          ) : null}
          <div className="doc-menu-label">标题级别</div>
          <div className="doc-convert-grid">
            {HEADING_LEVELS.map((level) => (
              <button
                key={level}
                type="button"
                className="doc-convert-btn"
                onClick={() => {
                  setBlockMenu(null);
                  convertBlockLocal(blockMenu.blockId, "heading", level);
                }}
                title={`标题 ${level}`}
              >
                H{level}
              </button>
            ))}
          </div>
        </FloatingMenu>
      ) : null}

      {subpageSettings
        ? (() => {
            const target = blockById(content.blocks, subpageSettings.blockId);
            if (!target || target.type !== "subpage_list") return null;
            const depth = subpageShowDepthOf(target);
            const hideEmpty = subpageHideEmptyOf(target);
            return (
              <FloatingMenu
                x={subpageSettings.x}
                y={subpageSettings.y}
                onClose={() => setSubpageSettings(null)}
                className="doc-subpages-settings-menu"
              >
                <div className="doc-subpages-settings" data-testid="doc-subpages-settings">
                  <div className="doc-menu-label">子页面列表设置</div>
                  <div className="doc-subpages-settings-row">
                    <span className="doc-subpages-settings-label">显示层级</span>
                    <div className="doc-subpages-settings-options">
                      {SUBPAGE_DEPTHS.map((value) => (
                        <button
                          key={value}
                          type="button"
                          className={`doc-mini-btn ${depth === value ? "active" : ""}`}
                          data-testid={`doc-subpages-depth-${value}`}
                          aria-pressed={depth === value}
                          title={SUBPAGE_DEPTH_LABELS[value]}
                          onClick={() => applySubpageSettings(target.id, { showDepth: value })}
                        >
                          {SUBPAGE_DEPTH_LABELS[value]}
                        </button>
                      ))}
                    </div>
                  </div>
                  <label className="doc-subpages-settings-row doc-subpages-settings-check">
                    <span className="doc-subpages-settings-label">没有子页面时隐藏整个块</span>
                    <input
                      type="checkbox"
                      data-testid="doc-subpages-hide-empty"
                      checked={hideEmpty}
                      onChange={(event) => applySubpageSettings(target.id, { hideEmpty: event.target.checked })}
                    />
                  </label>
                  <div className="doc-subpages-settings-actions">
                    <span className="doc-subpages-settings-hint">设置随 800ms 自动保存写回</span>
                    <button
                      type="button"
                      className="office-btn ghost"
                      data-testid="doc-subpages-settings-close"
                      onClick={() => setSubpageSettings(null)}
                    >
                      关闭
                    </button>
                  </div>
                </div>
              </FloatingMenu>
            );
          })()
        : null}

      {tocSettings
        ? (() => {
            const target = blockById(content.blocks, tocSettings.blockId);
            if (!target || target.type !== "table_of_contents") return null;
            return (
              <TocSettingsMenu
                x={tocSettings.x}
                y={tocSettings.y}
                block={target}
                headings={tocEntries}
                onApply={(patch) => applyTocSettings(target.id, patch)}
                onClose={() => setTocSettings(null)}
              />
            );
          })()
        : null}

      {smartFormat ? (
        <SmartFormatReport
          state={smartFormat}
          onToggleTables={toggleSmartFormatTables}
          onApply={applySmartFormat}
          onUndo={undoSmartFormat}
          onClose={() => setSmartFormat(null)}
        />
      ) : null}

      {slash ? (
        <FloatingMenu x={slash.x} y={slash.y} onClose={() => setSlash(null)} className="doc-slash-menu">
          <div className="doc-slash-head">
            <span className="doc-menu-label">插入内容（↑↓ 选择 · Enter 确认）</span>
            {slash.query ? <code className="doc-slash-query">/{slash.query}</code> : null}
          </div>
          {slashOptions.length === 0 ? (
            <div className="doc-menu-empty">没有匹配的块类型</div>
          ) : (
            slashOptions.map((option, idx) => {
              const prevGroup = idx > 0 ? slashOptions[idx - 1]?.group : null;
              const active = idx === Math.min(slashIndex, slashOptions.length - 1);
              return (
                <div key={`${option.type}-${option.level ?? ""}-${option.special ?? ""}`}>
                  {option.group !== prevGroup ? <div className="doc-slash-group">{option.group}</div> : null}
                  <button
                    type="button"
                    className={`office-menu-item doc-slash-item ${active ? "active" : ""}`}
                    onMouseEnter={() => setSlashIndex(idx)}
                    onClick={() => applySlashOption(option.type, option.level, option.special)}
                  >
                    <span className="doc-menu-icon" aria-hidden>
                      {option.icon}
                    </span>
                    <span className="doc-slash-label">{option.label}</span>
                    <span className="doc-slash-hint">{option.hint}</span>
                  </button>
                </div>
              );
            })
          )}
        </FloatingMenu>
      ) : null}

      {exportMenu ? (
        <FloatingMenu
          x={Math.max(12, window.innerWidth - 260)}
          y={70}
          onClose={() => setExportMenu(false)}
        >
          <div className="doc-menu-label">导出文档</div>
          <button type="button" className="office-menu-item" onClick={() => void exportDoc("md")}>
            Markdown（.md）
          </button>
          <button type="button" className="office-menu-item" onClick={() => void exportDoc("html")}>
            HTML（.html）
          </button>
          <button type="button" className="office-menu-item" onClick={() => void exportDoc("docx")}>
            Word（.docx）
          </button>
          <div className="doc-menu-sep" />
          <button
            type="button"
            className="office-menu-item"
            data-testid="docs-export-image"
            disabled={imageExporting}
            title="把当前正文导出为长图 PNG（超过 4000px 自动分页下载多张；跨域图片会转为占位符）"
            onClick={startLongImageExport}
          >
            {imageExporting ? "正在生成长图…" : "导出长图（PNG）"}
          </button>
        </FloatingMenu>
      ) : null}

      {pageMenu ? (
        <FloatingMenu
          x={Math.max(12, window.innerWidth - 330)}
          y={70}
          onClose={() => setPageMenu(false)}
          className="doc-page-menu"
        >
          <div className="doc-menu-label">页面设置</div>
          <label className="doc-page-field">
            <span>纸张</span>
            <select
              data-testid="docs-page-size"
              value={page.size}
              aria-label="纸张大小"
              onChange={(event) => changePage({ size: event.target.value as DocPage["size"] })}
            >
              {DOC_PAGE_SIZE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="doc-page-field">
            <span>方向</span>
            <select
              data-testid="docs-page-orientation"
              value={page.orientation}
              aria-label="页面方向"
              onChange={(event) => changePage({ orientation: event.target.value as DocPage["orientation"] })}
            >
              {DOC_PAGE_ORIENTATION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="doc-page-field">
            <span>页边距</span>
            <select
              data-testid="docs-page-margin"
              value={page.margin}
              aria-label="页边距"
              onChange={(event) => changePage({ margin: event.target.value as DocPage["margin"] })}
            >
              {DOC_PAGE_MARGIN_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="doc-page-field doc-page-text-field">
            <span>页眉</span>
            <input
              className="office-input"
              data-testid="docs-page-header"
              value={pageSetup.headerText ?? ""}
              maxLength={200}
              placeholder="如：机密 · {title}"
              aria-label="页眉文本（支持 {title} / {page} 变量）"
              onChange={(event) => changePageSetup({ headerText: event.target.value })}
            />
          </label>
          <label className="doc-page-field doc-page-text-field">
            <span>页脚</span>
            <input
              className="office-input"
              data-testid="docs-page-footer"
              value={pageSetup.footerText ?? ""}
              maxLength={200}
              placeholder="如：第 {page} 页 · {title}"
              aria-label="页脚文本（支持 {title} / {page} 变量）"
              onChange={(event) => changePageSetup({ footerText: event.target.value })}
            />
          </label>
          <label className="doc-page-field doc-page-check-field">
            <span>页码</span>
            <span className="doc-page-inline">
              <input
                type="checkbox"
                data-testid="docs-page-numbers"
                checked={pageSetup.showPageNumbers}
                aria-label="打印 / 导出时显示页码"
                onChange={(event) => changePageSetup({ showPageNumbers: event.target.checked })}
              />
              显示页码
              <input
                className="office-input doc-page-start"
                data-testid="docs-page-start"
                type="number"
                min={1}
                max={MAX_START_PAGE}
                value={pageSetup.startPage}
                disabled={!pageSetup.showPageNumbers}
                aria-label="页码起始页"
                title="页码起始页（1–9999）"
                onChange={(event) => changePageSetup({ startPage: sanitizeStartPage(event.target.value) ?? 1 })}
              />
              起
            </span>
          </label>
          <div className="doc-page-hint">
            画布宽度、打印 @page 与 Word 导出的纸张 / 页边距会同步更新；页眉页脚支持 {"{title}"} / {"{page}"} 变量（打印与导出时生效，屏幕编辑态不显示）。页码在打印 / HTML / DOCX 生效，Markdown 导出会忽略并提示。当前：{pageSetupLabel(pageSetup)}。
          </div>
        </FloatingMenu>
      ) : null}

      {colorMenu ? (
        <FloatingMenu
          x={Math.max(12, (document.querySelector(".doc-formatbar") as HTMLElement)?.getBoundingClientRect().left ?? 200) + 260}
          y={112}
          onClose={() => setColorMenu(null)}
        >
          <div className="doc-menu-label">{colorMenu === "color" ? "文字颜色" : "背景色"}</div>
          <div className="doc-color-grid">
            {(colorMenu === "color" ? TEXT_COLORS : BG_COLORS).map((color) => (
              <button
                key={color}
                type="button"
                className="doc-color-swatch"
                style={{ background: color }}
                title={color}
                aria-label={color}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  applyFormat(colorMenu === "color" ? { kind: "color", value: color } : { kind: "bg", value: color });
                  setColorMenu(null);
                }}
              />
            ))}
          </div>
          <button
            type="button"
            className="office-menu-item"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              applyFormat({ kind: "clear" });
              setColorMenu(null);
            }}
          >
            清除样式
          </button>
        </FloatingMenu>
      ) : null}

      {mentionMenu ? (
        <FloatingMenu
          x={mentionMenu.x}
          y={mentionMenu.y}
          onClose={() => setMentionMenu(null)}
          className="doc-mention-menu"
        >
          <div className="doc-menu-label">提及（@ · ↑↓ 选择）</div>
          <button
            type="button"
            className={`office-menu-item doc-mention-option ${mentionIndex === 0 ? "active" : ""}`}
            data-testid="doc-reminder"
            onMouseEnter={() => setMentionIndex(0)}
            onClick={openReminderFromMention}
          >
            <span className="doc-mention-option-icon" aria-hidden>
              ⏰
            </span>
            提醒（选择日期时间）
          </button>
          <div className="doc-menu-sep" />
          <button
            type="button"
            className={`office-menu-item doc-mention-option ${mentionIndex === 1 ? "active" : ""}`}
            data-testid="doc-mention-user"
            onMouseEnter={() => setMentionIndex(1)}
            onClick={() => insertMention({ kind: "user", name: getCurrentUser() ?? "本地用户" })}
          >
            <span className="doc-mention-option-icon" aria-hidden>
              👤
            </span>
            @{getCurrentUser() ?? "本地用户"}（当前用户）
          </button>
          <div className="doc-menu-sep" />
          <div className="doc-menu-label">文档</div>
          {mentionCandidates.docs.length ? (
            mentionCandidates.docs.map((doc, dIdx) => (
              <button
                key={doc.id}
                type="button"
                className={`office-menu-item doc-mention-option ${mentionIndex === dIdx + 2 ? "active" : ""}`}
                data-testid="doc-mention-doc"
                onMouseEnter={() => setMentionIndex(dIdx + 2)}
                onClick={() => insertMention({ kind: "doc", id: doc.id, title: doc.title || "未命名文档" })}
              >
                <span className="doc-mention-option-icon" aria-hidden>
                  {doc.icon || "📄"}
                </span>
                <span className="doc-mention-option-title">{doc.title || "未命名文档"}</span>
              </button>
            ))
          ) : (
            <div className="doc-menu-empty" data-testid="doc-mention-empty">
              {mentionDocs.length ? "没有匹配的文档" : "还没有其它文档"}
            </div>
          )}
        </FloatingMenu>
      ) : null}

      {equationDialog ? (
        <Modal
          title={
            equationDialog.mode === "block"
              ? "编辑公式块"
              : equationDialog.mode === "inline-edit"
                ? "编辑行内公式"
                : "插入行内公式"
          }
          onClose={() => setEquationDialog(null)}
          width={560}
        >
          <div data-testid="doc-equation-edit" className="doc-equation-dialog">
            <EquationEditorForm
              initialLatex={equationDialog.latex}
              allowDelete={equationDialog.mode !== "inline-insert"}
              onSubmit={submitEquation}
              onDelete={deleteEquation}
              onClose={() => setEquationDialog(null)}
            />
          </div>
        </Modal>
      ) : null}

      {imageDialog ? (
        <ImageDialog
          initialUrl={imageDialog.url}
          initialAlt={imageDialog.alt}
          notify={notify}
          onClose={() => setImageDialog(null)}
          onSubmit={(url, alt) => submitImage(url, alt)}
        />
      ) : null}

      {bookmarkDialog ? (
        <Modal title="插入书签" onClose={() => setBookmarkDialog(null)}>
          <BookmarkForm
            initialUrl={bookmarkDialog.url}
            initialTitle={bookmarkDialog.title}
            onSubmit={(url, bookmarkTitle) => submitBookmark(url, bookmarkTitle)}
          />
        </Modal>
      ) : null}

      {embedDialog ? (
        <Modal title="视频 / 内嵌网页" onClose={() => setEmbedDialog(null)}>
          <EmbedForm
            initialUrl={embedDialog.url}
            initialTitle={embedDialog.title}
            initialKind={embedDialog.kind}
            onSubmit={(url, embedTitle, kind) => submitEmbed(url, embedTitle, kind)}
          />
        </Modal>
      ) : null}

      {shortcutsOpen ? (
        <Modal title="键盘快捷键" onClose={() => setShortcutsOpen(false)} width={680}>
          <div className="doc-shortcuts" data-testid="docs-shortcuts">
            {SHORTCUT_GROUPS.map((group) => (
              <section key={group.title} className="doc-shortcuts-group">
                <h4>{group.title}</h4>
                <dl className="doc-shortcuts-list">
                  {group.items.map((item) => (
                    <div key={`${item.keys}-${item.label}`} className="doc-shortcuts-row">
                      <dt>
                        <kbd>{item.keys}</kbd>
                      </dt>
                      <dd>{item.label}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
            <p className="doc-shortcuts-hint">按 Esc 或点击右上角关闭；在正文中按 ? 可随时打开本面板。</p>
          </div>
        </Modal>
      ) : null}

      {linkDialog ? (
        <PromptDialog
          title="插入链接"
          label="链接地址"
          initialValue={linkDialog.url}
          confirmText="应用"
          onClose={() => setLinkDialog(null)}
          onSubmit={(value) => {
            if (!value.trim()) return;
            submitLink(value);
          }}
        />
      ) : null}

      {trashConfirm ? (
        <ConfirmDialog
          title="移入回收站"
          confirmText="移入回收站"
          message={`确定要把《${title || "未命名文档"}》移入回收站吗？可以在回收站恢复。`}
          onClose={() => setTrashConfirm(false)}
          onConfirm={moveToTrash}
        />
      ) : null}

      {/* Batch 7：导出长图的隐藏只读渲染源（StaticBlocks，无编辑控件）。
          位置在屏幕外，仅用于高度测量与 SVG 序列化；导出结束后卸载。 */}
      {imageExporting ? (
        <div
          className="doc-long-image-source doc-long-image-root"
          data-testid="doc-long-image-source"
          ref={imageSourceRef}
          aria-hidden
          style={{ width: `${imageSourceWidth}px` }}
        >
          <style dangerouslySetInnerHTML={{ __html: longImageCss() }} />
          <div className="doc-long-image-title">
            <span className="doc-long-image-icon" aria-hidden>
              {icon || "📄"}
            </span>
            <span className="doc-long-image-title-text">{title || "未命名文档"}</span>
          </div>
          <StaticBlocks blocks={content.blocks} />
          {footnoteNumbers.list.length ? (
            <section className="doc-long-image-footnotes">
              <div className="doc-long-image-footnotes-title">脚注</div>
              <ol>
                {footnoteNumbers.list.map((footnote) => (
                  <li key={footnote.id} value={footnote.number}>
                    <span>{footnote.text}</span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
          <div className="doc-long-image-footer">Heron 在线文档 · 长图导出</div>
        </div>
      ) : null}

      {imageExporting ? (
        <div className="doc-long-image-loading" data-testid="docs-export-image-loading" role="status" aria-live="polite">
          <span className="doc-long-image-spinner" aria-hidden />
          正在生成长图…（长文档会自动分页下载多张 PNG）
        </div>
      ) : null}

      {/* Batch 12：文档演示模式（全屏分页放映）。组件内部 createPortal 到 body，
          只读渲染当前文档、不发请求、不改正文；Esc / ✕ 退出。 */}
      {presentOpen ? (
        <DocPresenter
          title={title || "未命名文档"}
          content={content}
          onClose={() => setPresentOpen(false)}
        />
      ) : null}

      {/* 打印页眉 / 页脚：屏幕上隐藏，@media print 时固定定位在每页重复出现；
          页码由 CSS 分页媒体（@page 边距盒 + counter(page)）生成。 */}
      {printHeaderText ? (
        <header className="doc-print-header" data-testid="docs-print-header" aria-hidden>
          <span className="doc-print-header-text">{printHeaderText}</span>
        </header>
      ) : null}
      <footer className="doc-print-footer" data-testid="docs-print-footer" aria-hidden>
        <span className="doc-print-footer-title">{printFooterText || `《${title || "未命名文档"}》`}</span>
        <span className="doc-print-footer-meta">{printFooterText ? "Heron 在线文档" : "Heron 在线文档 · 打印 / 另存为 PDF"}</span>
      </footer>
    </div>
  );
}

/**
 * 目录导航组件设置弹层（Batch 10）：标题层级多选、隐藏标题（从当前标题选择 /
 * 手动添加文本）、页码开关、条目样式与实时预览。所有设置立即写回目录块并随
 * 800ms 自动保存提交（一次块级内容 PATCH）。
 */
function TocSettingsMenu({
  x,
  y,
  block,
  headings,
  onApply,
  onClose,
}: {
  x: number;
  y: number;
  block: DocBlock;
  headings: DocTocEntry[];
  onApply: (patch: TocSettingsPatch) => void;
  onClose: () => void;
}) {
  const config: TocConfig = tocConfigOf(block);
  const [customHeading, setCustomHeading] = useState("");
  const hidden = config.hiddenHeadings;
  const headingTexts = [...new Set(headings.map((entry) => entry.text).filter((text) => Boolean(text)))];
  const previewEntries = filterTocEntries(headings, config);
  const toggleLevel = (level: number) => {
    const active = config.levels.includes(level);
    // 至少保留一个层级：全部取消时目录会变成空壳，这里直接忽略最后一次取消。
    if (active && config.levels.length <= 1) return;
    onApply({ levels: active ? config.levels.filter((item) => item !== level) : [...config.levels, level] });
  };
  const toggleHidden = (text: string) => {
    if (hidden.includes(text)) {
      onApply({ hiddenHeadings: hidden.filter((item) => item !== text) });
      return;
    }
    if (hidden.length >= MAX_TOC_HIDDEN_HEADINGS) return;
    onApply({ hiddenHeadings: [...hidden, text] });
  };
  const addCustomHeading = () => {
    const text = customHeading.trim();
    if (!text || hidden.length >= MAX_TOC_HIDDEN_HEADINGS) return;
    onApply({ hiddenHeadings: [...hidden, text] });
    setCustomHeading("");
  };
  const customOnly = hidden.filter((text) => !headingTexts.includes(text));
  return (
    <FloatingMenu x={x} y={y} onClose={onClose} className="doc-toc-settings-menu">
      <div className="doc-toc-settings" data-testid="doc-toc-settings">
        <div className="doc-menu-label">目录导航设置</div>
        <div className="doc-toc-settings-row">
          <span className="doc-toc-settings-label">显示标题层级</span>
          <div className="doc-toc-settings-options">
            {TOC_LEVELS.map((level) => (
              <button
                key={level}
                type="button"
                className={`doc-mini-btn ${config.levels.includes(level) ? "active" : ""}`}
                data-testid={`doc-toc-level-${level}`}
                aria-pressed={config.levels.includes(level)}
                title={`显示 H${level} 标题`}
                onClick={() => toggleLevel(level)}
              >
                H{level}
              </button>
            ))}
          </div>
        </div>
        <div className="doc-toc-settings-row">
          <span className="doc-toc-settings-label">条目样式</span>
          <div className="doc-toc-settings-options">
            {TOC_STYLES.map((style) => (
              <button
                key={style}
                type="button"
                className={`doc-mini-btn ${config.style === style ? "active" : ""}`}
                data-testid={`doc-toc-style-${style}`}
                aria-pressed={config.style === style}
                onClick={() => onApply({ style })}
              >
                {TOC_STYLE_LABELS[style]}
              </button>
            ))}
          </div>
        </div>
        <label className="doc-toc-settings-row doc-toc-settings-check">
          <span className="doc-toc-settings-label">显示页码（HTML / 打印导出；预览显示序号）</span>
          <input
            type="checkbox"
            data-testid="doc-toc-page-numbers"
            checked={config.showPageNumbers}
            onChange={(event) => onApply({ showPageNumbers: event.target.checked })}
          />
        </label>
        <div className="doc-menu-sep" />
        <div className="doc-menu-label">
          隐藏标题（{hidden.length}/{MAX_TOC_HIDDEN_HEADINGS}）
        </div>
        <div className="doc-toc-hidden-picker" data-testid="doc-toc-hidden-list">
          {headingTexts.length ? (
            headingTexts.slice(0, 50).map((text) => (
              <label key={text} className="doc-toc-hidden-option-row">
                <input
                  type="checkbox"
                  data-testid="doc-toc-hidden-option"
                  data-heading={text}
                  checked={hidden.includes(text)}
                  disabled={!hidden.includes(text) && hidden.length >= MAX_TOC_HIDDEN_HEADINGS}
                  onChange={() => toggleHidden(text)}
                />
                <span className="doc-toc-hidden-text">{text}</span>
              </label>
            ))
          ) : (
            <div className="doc-toc-hidden-empty">当前文档还没有标题，添加 H1-H6 标题后可在此选择隐藏。</div>
          )}
          {customOnly.length ? (
            <div className="doc-toc-hidden-custom">
              {customOnly.map((text) => (
                <span key={text} className="doc-toc-hidden-chip" data-testid="doc-toc-hidden-chip">
                  {text}
                  <button
                    type="button"
                    className="doc-toc-hidden-remove"
                    data-testid="doc-toc-hidden-remove"
                    title={`取消隐藏「${text}」`}
                    aria-label={`取消隐藏 ${text}`}
                    onClick={() => toggleHidden(text)}
                  >
                    ✕
                  </button>
                </span>
              ))}
            </div>
          ) : null}
        </div>
        <div className="doc-toc-settings-add">
          <input
            className="office-input"
            data-testid="doc-toc-hidden-input"
            value={customHeading}
            maxLength={MAX_TOC_HIDDEN_HEADING_TEXT}
            placeholder="手动添加要隐藏的标题文本"
            aria-label="要隐藏的标题文本"
            onChange={(event) => setCustomHeading(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addCustomHeading();
              }
            }}
          />
          <button
            type="button"
            className="doc-mini-btn"
            data-testid="doc-toc-hidden-add"
            disabled={!customHeading.trim() || hidden.length >= MAX_TOC_HIDDEN_HEADINGS}
            onClick={addCustomHeading}
          >
            添加
          </button>
        </div>
        <div className="doc-toc-settings-preview" data-testid="doc-toc-settings-preview">
          <div className="doc-toc-settings-preview-title">
            实时预览（{previewEntries.length} 项{previewEntries.length > 6 ? "，仅显示前 6 项" : ""}）
          </div>
          {previewEntries.length ? (
            <ol className={`doc-toc-settings-preview-list toc-style-${config.style}`}>
              {previewEntries.slice(0, 6).map((entry, index) => (
                <li key={entry.blockId} className="doc-toc-settings-preview-item" data-level={entry.level}>
                  {config.showPageNumbers ? <span className="doc-toc-number">{index + 1}.</span> : null}
                  {entry.text || "（空标题）"}
                </li>
              ))}
            </ol>
          ) : (
            <div className="doc-toc-settings-preview-empty">当前设置下没有可显示的标题。</div>
          )}
        </div>
        <div className="doc-toc-settings-actions">
          <span className="doc-toc-settings-hint">设置随 800ms 自动保存写回</span>
          <button
            type="button"
            className="doc-mini-btn"
            data-testid="doc-toc-settings-reset"
            onClick={() =>
              onApply({ levels: [1, 2, 3], hiddenHeadings: [], showPageNumbers: false, style: "bullet" })
            }
          >
            恢复默认
          </button>
          <button type="button" className="office-btn ghost" data-testid="doc-toc-settings-close" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </FloatingMenu>
  );
}

/**
 * 智能排版报告弹层（Batch 10）：先预览再应用；应用后保留「撤销」入口。
 * 统计四类核心处理量（空段落 / 空标题 / 空格 / 列表项），其它处理量一并展示。
 */
function SmartFormatReport({
  state,
  onToggleTables,
  onApply,
  onUndo,
  onClose,
}: {
  state: SmartFormatReportState;
  onToggleTables: (trimTables: boolean) => void;
  onApply: () => void;
  onUndo: () => void;
  onClose: () => void;
}) {
  const { plan, applied, trimTables } = state;
  const stats = plan.stats;
  const items: Array<{ key: string; label: string; value: number }> = [
    { key: "empty-paragraphs", label: "空段落", value: stats.emptyParagraphs },
    { key: "empty-headings", label: "空标题", value: stats.emptyHeadings },
    { key: "spaces", label: "空格", value: stats.spaces },
    { key: "list-items", label: "列表项", value: stats.listItems },
    { key: "empty-containers", label: "空引用 / 高亮块", value: stats.emptyContainers },
  ];
  if (trimTables) {
    items.push({ key: "table-rows", label: "表格空行", value: stats.tableRows });
    items.push({ key: "table-columns", label: "表格空列", value: stats.tableColumns });
  }
  return (
    <Modal title="智能排版报告" onClose={onClose} width={580}>
      <div className="doc-smart-format-report" data-testid="docs-smart-format-report">
        <p className="doc-smart-format-hint" data-testid="docs-smart-format-status">
          {applied
            ? "已应用到正文：本地内容已更新并随一次自动保存写回，可点「撤销本次排版」恢复。"
            : "以下为预览结果，尚未修改正文。点「应用排版」后会保存一次撤销快照，并随一次自动保存 PATCH 写回。"}
        </p>
        <div className="doc-smart-format-stats">
          {items.map((item) => (
            <div key={item.key} className="doc-smart-format-stat" data-testid={`docs-smart-format-stat-${item.key}`}>
              <strong>{item.value}</strong>
              <span>{item.label}</span>
            </div>
          ))}
        </div>
        <label className="doc-smart-format-trim">
          <input
            type="checkbox"
            data-testid="docs-smart-format-trim-tables"
            checked={trimTables}
            disabled={applied}
            onChange={(event) => onToggleTables(event.target.checked)}
          />
          同时裁剪表格末尾的空行 / 空列（默认关闭，避免误删有意的留白）
        </label>
        <div className="doc-smart-format-changes">
          {plan.changes.length ? (
            <>
              {plan.changes.slice(0, 12).map((change, index) => (
                <div key={`${change.kind}-${change.blockId}-${index}`} className="doc-smart-format-change" data-testid="docs-smart-format-change">
                  <span className="doc-smart-format-change-label">{change.label}</span>
                  <code>{change.blockId}</code>
                </div>
              ))}
              {plan.changes.length > 12 ? (
                <div className="doc-smart-format-more">…共 {plan.changes.length} 项变更（应用时一次性处理）</div>
              ) : null}
            </>
          ) : (
            <div className="doc-smart-format-empty" data-testid="docs-smart-format-empty">
              文档已经很整洁，没有需要整理的内容。
            </div>
          )}
        </div>
        <div className="doc-smart-format-actions">
          {applied ? (
            <button type="button" className="office-btn ghost" data-testid="docs-smart-format-undo" onClick={onUndo}>
              撤销本次排版
            </button>
          ) : (
            <span className="doc-smart-format-actions-hint">应用后可用 Ctrl/⌘+Z 或此处按钮撤销</span>
          )}
          <span className="office-toolbar-spacer" />
          <button type="button" className="office-btn ghost" data-testid="docs-smart-format-close" onClick={onClose}>
            关闭
          </button>
          <button
            type="button"
            className="office-btn primary"
            data-testid="docs-smart-format-apply"
            disabled={applied || !plan.changes.length}
            onClick={onApply}
          >
            {applied ? "已应用" : "应用排版"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * 文档编辑器外壳：内部 DocEditor 以文档 id 为 key 重新挂载。
 * `@文档` 提及点击时通过 onOpenDoc 切换 activeId，在办公套件内部打开另一篇文档
 * （共享 `surface.ts` 的 OfficeEditorProps 没有路由能力，因此由本模块内部维护）。
 */
export function OfficeEditor({ id, onClose, notify }: OfficeEditorProps) {
  const [activeId, setActiveId] = useState(id);
  useEffect(() => {
    setActiveId(id);
  }, [id]);
  return <DocEditor key={activeId} id={activeId} onClose={onClose} notify={notify} onOpenDoc={setActiveId} />;
}

/** 公式编辑表单：LaTeX 输入 + KaTeX 实时预览 + 语法提示（Batch 2）。 */
function EquationEditorForm({
  initialLatex,
  allowDelete,
  onSubmit,
  onDelete,
  onClose,
}: {
  initialLatex: string;
  allowDelete: boolean;
  onSubmit: (latex: string) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const [latex, setLatex] = useState(initialLatex);
  const Error = validateLatex(latex);
  return (
    <>
      <div className="office-field">
        <label>LaTeX 源码</label>
        <textarea
          className="office-input doc-textarea doc-equation-input"
          data-testid="doc-equation-input"
          value={latex}
          maxLength={MAX_EQUATION_LATEX}
          rows={3}
          placeholder="如：E = mc^2 或 \\frac{a}{b} = \\sqrt{c}"
          autoFocus
          spellCheck={false}
          onChange={(event) => setLatex(event.target.value)}
        />
        {Error ? (
          <div className="doc-dialog-hint doc-equation-error" data-testid="doc-equation-error">
            {Error}
          </div>
        ) : null}
      </div>
      <div className="office-field">
        <label>实时预览</label>
        <div
          className="doc-equation-preview"
          data-testid="doc-equation-preview"
          dangerouslySetInnerHTML={{ __html: renderEquationHtml(latex || "\\text{输入 LaTeX 预览}", true) }}
        />
      </div>
      <div className="office-modal-foot doc-inline-foot">
        {allowDelete ? (
          <button type="button" className="office-btn ghost danger" data-testid="doc-equation-delete" onClick={onDelete}>
            删除公式
          </button>
        ) : null}
        <span className="office-toolbar-spacer" />
        <button type="button" className="office-btn" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className="office-btn primary"
          data-testid="doc-equation-save"
          disabled={!latex.trim()}
          onClick={() => onSubmit(latex)}
        >
          保存公式
        </button>
      </div>
    </>
  );
}

/** 默认提醒时间：一小时后（本地墙钟 ISO 分钟串）。 */
export function defaultReminderAt(now = Date.now()): string {
  return formatReminderAt(now + 60 * 60 * 1_000);
}

/** 提醒时间可选的最近 / 最远边界（datetime-local 的 min / max）。 */
export function reminderAtBounds(now = Date.now()): { min: string; max: string } {
  return {
    min: "2000-01-01T00:00",
    max: formatReminderAt(now + 10 * 365.25 * 24 * 60 * 60 * 1_000),
  };
}

/** 脚注表单（Batch 5）：填写 / 修改脚注正文，可删除已有脚注。 */
function FootnoteForm({
  initialText,
  allowDelete,
  onSubmit,
  onDelete,
  onClose,
}: {
  initialText: string;
  allowDelete: boolean;
  onSubmit: (text: string) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(initialText);
  const valid = Boolean(text.trim());
  return (
    <>
      <div className="office-field">
        <label>脚注正文（显示在文档末尾的「脚注」区，编号按正文出现顺序自动生成）</label>
        <textarea
          className="office-input doc-textarea"
          data-testid="doc-footnote-text"
          value={text}
          maxLength={MAX_FOOTNOTE_TEXT}
          rows={4}
          placeholder="如：数据来源：2026 年 Q4 财报"
          autoFocus
          onChange={(event) => setText(event.target.value)}
        />
        <div className="doc-dialog-hint">
          已输入 {text.length} / {MAX_FOOTNOTE_TEXT} 字符；脚注正文不参与字数与搜索统计。
        </div>
      </div>
      <div className="office-modal-foot doc-inline-foot">
        {allowDelete ? (
          <button type="button" className="office-btn ghost danger" data-testid="doc-footnote-delete" onClick={onDelete}>
            删除脚注
          </button>
        ) : null}
        <span className="office-toolbar-spacer" />
        <button type="button" className="office-btn" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className="office-btn primary"
          data-testid="doc-footnote-submit"
          disabled={!valid}
          onClick={() => onSubmit(text)}
        >
          {allowDelete ? "保存脚注" : "插入脚注"}
        </button>
      </div>
    </>
  );
}

/** 日期提醒表单（Batch 5）：日期时间 + 可选说明；过期时间允许（用于历史提醒）。 */
function ReminderForm({
  initialAt,
  initialText,
  allowDelete,
  onSubmit,
  onDelete,
  onClose,
}: {
  initialAt: string;
  initialText: string;
  allowDelete: boolean;
  onSubmit: (at: string, text: string) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const [at, setAt] = useState(initialAt);
  const [text, setText] = useState(initialText);
  const bounds = reminderAtBounds();
  const valid = Boolean(sanitizeReminderAt(at));
  const label = valid ? reminderLabel({ at, ...(text.trim() ? { text: text.trim() } : {}) }) : "";
  return (
    <>
      <div className="office-field">
        <label>提醒时间（本地时区，最远可设到未来 10 年；到点后显示为过期红字）</label>
        <input
          type="datetime-local"
          className="office-input"
          data-testid="doc-reminder-at"
          value={at}
          min={bounds.min}
          max={bounds.max}
          onChange={(event) => setAt(event.target.value)}
        />
        {!valid && at ? <div className="doc-dialog-hint doc-reminder-error">时间格式无效或超出可设置范围</div> : null}
      </div>
      <div className="office-field">
        <label>提醒说明（可选，≤{MAX_REMINDER_TEXT} 字符）</label>
        <input
          className="office-input"
          data-testid="doc-reminder-text"
          value={text}
          maxLength={MAX_REMINDER_TEXT}
          placeholder="如：给客户回电话"
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      {label ? (
        <div className="doc-reminder-preview" data-testid="doc-reminder-preview">
          预览：<span className="doc-reminder">{label}</span>
        </div>
      ) : null}
      <div className="office-modal-foot doc-inline-foot">
        {allowDelete ? (
          <button type="button" className="office-btn ghost danger" data-testid="doc-reminder-delete" onClick={onDelete}>
            删除提醒
          </button>
        ) : null}
        <span className="office-toolbar-spacer" />
        <button type="button" className="office-btn" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className="office-btn primary"
          data-testid="doc-reminder-submit"
          disabled={!valid}
          onClick={() => onSubmit(at, text)}
        >
          {allowDelete ? "保存提醒" : "插入提醒"}
        </button>
      </div>
    </>
  );
}

/** 书签表单：地址 + 标题，避免为了两个字段开两次弹窗。 */
function BookmarkForm({
  initialUrl,
  initialTitle,
  onSubmit,
}: {
  initialUrl: string;
  initialTitle: string;
  onSubmit: (url: string, title: string) => void;
}) {
  const [url, setUrl] = useState(initialUrl);
  const [titleValue, setTitleValue] = useState(initialTitle);
  return (
    <>
      <div className="office-field">
        <label>链接地址</label>
        <input
          className="office-input"
          value={url}
          placeholder="https://example.com"
          onChange={(event) => setUrl(event.target.value)}
          autoFocus
        />
      </div>
      <div className="office-field">
        <label>标题（可选）</label>
        <input
          className="office-input"
          value={titleValue}
          placeholder="链接标题"
          onChange={(event) => setTitleValue(event.target.value)}
        />
      </div>
      <div className="office-modal-foot doc-inline-foot">
        <button type="button" className="office-btn primary" disabled={!url.trim()} onClick={() => onSubmit(url, titleValue)}>
          插入书签
        </button>
      </div>
    </>
  );
}

/** 视频 / 内嵌网页表单：URL + 标题 + 类型（视频/网页）。 */
function EmbedForm({
  initialUrl,
  initialTitle,
  initialKind,
  onSubmit,
}: {
  initialUrl: string;
  initialTitle: string;
  initialKind: EmbedKind;
  onSubmit: (url: string, title: string, kind: EmbedKind) => void;
}) {
  const [url, setUrl] = useState(initialUrl);
  const [titleValue, setTitleValue] = useState(initialTitle);
  const [kind, setKind] = useState<EmbedKind>(initialKind);
  const valid = /^https?:\/\/[^\s]+$/i.test(url.trim());
  return (
    <>
      <div className="office-field">
        <label>网址（仅支持 http(s)，可直接粘贴 B 站 / YouTube / 优酷视频页或任意可嵌入网页）</label>
        <input
          className="office-input"
          data-testid="docs-embed-url"
          value={url}
          placeholder="https://www.bilibili.com/video/BV..."
          onChange={(event) => setUrl(event.target.value)}
          autoFocus
        />
        {url.trim() && !valid ? <div className="doc-dialog-hint">链接必须以 http:// 或 https:// 开头</div> : null}
      </div>
      <div className="office-field">
        <label>标题（可选）</label>
        <input
          className="office-input"
          data-testid="docs-embed-title"
          value={titleValue}
          placeholder="内嵌内容标题"
          onChange={(event) => setTitleValue(event.target.value)}
        />
      </div>
      <div className="office-field">
        <label>类型</label>
        <div className="doc-embed-kind-picker">
          <button
            type="button"
            className={`office-btn ghost ${kind === "video" ? "primary" : ""}`}
            data-testid="docs-embed-kind-video"
            onClick={() => setKind("video")}
          >
            🎬 视频
          </button>
          <button
            type="button"
            className={`office-btn ghost ${kind === "web" ? "primary" : ""}`}
            data-testid="docs-embed-kind-web"
            onClick={() => setKind("web")}
          >
            🌐 网页
          </button>
        </div>
      </div>
      <div className="office-modal-foot doc-inline-foot">
        <button type="button" className="office-btn primary" disabled={!valid} onClick={() => onSubmit(url, titleValue, kind)}>
          插入内嵌块
        </button>
      </div>
    </>
  );
}

/**
 * 图片裁剪弹层（Batch 4）：四边滑杆 + 数字输入 + 实时预览 + 蒙版快捷按钮 + 重置。
 * 裁剪比例只保存百分比（不依赖图片内在尺寸），左右 / 上下合计由滑杆上限保证 ≤90。
 */
function ImageCropDialog({
  block,
  onClose,
  onApply,
}: {
  block: DocBlock;
  onClose: () => void;
  onApply: (crop: ImageCrop | undefined, mask: ImageMask) => void;
}) {
  const initialCrop = imageCropOf(block);
  const [crop, setCrop] = useState<ImageCrop>(initialCrop ?? { top: 0, right: 0, bottom: 0, left: 0 });
  const [mask, setMask] = useState<ImageMask>(imageMaskOf(block.mask));
  const effectiveCrop = normalizeImageCrop(crop);
  const previewStyles =
    imageCropStyles({ crop: effectiveCrop, mask: mask === "rect" ? undefined : mask, width: 100 }) ?? {
      frame: {
        width: "100%",
        maxWidth: "100%",
        display: "inline-block",
        overflow: "hidden",
        verticalAlign: "bottom",
        lineHeight: 0,
      },
      inner: { width: "100%", marginLeft: "0%" },
      img: { display: "block", width: "100%", maxWidth: "100%" },
    };
  const edgeValue = (edge: "top" | "right" | "bottom" | "left") => crop[edge];
  const setEdge = (edge: "top" | "right" | "bottom" | "left", raw: number) => {
    const max = cropEdgeMax(edge, crop);
    const value = Math.max(0, Math.min(max, Math.round(Number.isFinite(raw) ? raw : 0)));
    setCrop((previous) => ({ ...previous, [edge]: value }));
  };
  const total = effectiveCrop
    ? `上 ${effectiveCrop.top}% 右 ${effectiveCrop.right}% 下 ${effectiveCrop.bottom}% 左 ${effectiveCrop.left}%`
    : "未裁剪";
  return (
    <div className="doc-image-crop-dialog" data-testid="doc-image-crop-dialog">
      <div className="doc-image-crop-preview">
        <span className="doc-image-crop-frame" style={previewStyles.frame}>
          <span className="doc-image-crop-inner" style={previewStyles.inner}>
            <img src={block.src ?? ""} alt={block.alt ?? "裁剪预览"} style={previewStyles.img} draggable={false} />
          </span>
        </span>
      </div>
      <div className="doc-image-crop-edges">
        {(
          [
            ["top", "上"],
            ["right", "右"],
            ["bottom", "下"],
            ["left", "左"],
          ] as const
        ).map(([edge, label]) => (
          <div className="doc-image-crop-edge" key={edge}>
            <label htmlFor={`doc-crop-${edge}`}>{label}</label>
            <input
              id={`doc-crop-${edge}`}
              type="range"
              min={0}
              max={cropEdgeMax(edge, crop)}
              step={1}
              value={edgeValue(edge)}
              data-testid={`doc-image-crop-${edge}`}
              aria-label={`${label}边裁剪百分比`}
              onChange={(event) => setEdge(edge, Number(event.target.value))}
            />
            <input
              type="number"
              className="office-input doc-image-crop-number"
              min={0}
              max={cropEdgeMax(edge, crop)}
              value={edgeValue(edge)}
              data-testid={`doc-image-crop-${edge}-number`}
              aria-label={`${label}边裁剪数字`}
              onChange={(event) => setEdge(edge, Number(event.target.value))}
            />
            <span className="doc-image-crop-unit">%</span>
          </div>
        ))}
      </div>
      <div className="doc-image-crop-masks">
        <span className="doc-image-crop-label">蒙版</span>
        {IMAGE_MASKS.map((value) => (
          <button
            key={value}
            type="button"
            className={`office-btn ghost ${mask === value ? "primary" : ""}`}
            data-testid={`doc-image-crop-mask-${value}`}
            onClick={() => setMask(value)}
          >
            {IMAGE_MASK_LABELS[value]}
          </button>
        ))}
        <span className="office-toolbar-spacer" />
        <button
          type="button"
          className="office-btn ghost"
          data-testid="doc-image-crop-reset-dialog"
          onClick={() => {
            setCrop({ top: 0, right: 0, bottom: 0, left: 0 });
            setMask("rect");
          }}
        >
          重置裁剪
        </button>
      </div>
      <p className="doc-image-crop-hint">
        当前：{total}
        {mask !== "rect" ? ` · 蒙版：${IMAGE_MASK_LABELS[mask]}` : ""}（HTML 导出会保留裁剪与蒙版，Markdown 降级为普通图片）
      </p>
      <div className="office-modal-foot doc-inline-foot">
        <button type="button" className="office-btn ghost" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className="office-btn primary"
          data-testid="doc-image-crop-apply"
          onClick={() => onApply(effectiveCrop, mask)}
        >
          应用裁剪
        </button>
      </div>
    </div>
  );
}
