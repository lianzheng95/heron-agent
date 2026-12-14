/**
 * 块渲染层：把 DocBlock 渲染成可编辑的飞书式块，并暴露编辑器需要的操作桥。
 *
 * Editor 只关心「内容模型 + 操作」，这里负责每个块的具体交互（gutter、拖拽、
 * 表格增删行列、折叠块子块、图片/书签卡片等）。
 */
import { useEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import {
  InlineEditor,
  type FocusRequest,
  type InlineEditorHandle,
  type InlineSpecial,
  type MentionTrigger,
  type SlashTrigger,
} from "./InlineEditor";
import { renderEquationHtml } from "./katex";
import { CODE_LANGUAGES, highlightToHtml, normalizeCodeLanguage, tokenizeCode } from "./highlight";
import { MERMAID_TEMPLATES, renderMermaidSvg, type DiagramKind } from "./mermaid-svg";
import {
  BLOCK_TYPE_LABEL,
  COLUMN_RATIO_PRESETS,
  IMAGE_MASK_LABELS,
  IMAGE_MASKS,
  IMAGE_WIDTH_PRESETS,
  MAX_COLUMNS,
  MAX_IMAGE_CAPTION,
  MAX_IMAGE_CROP_SUM,
  MIN_COLUMNS,
  TABLE_MAX_COL_WIDTH,
  TABLE_MIN_COL_WIDTH,
  addTableCellMerge,
  anchorRectCenterStyle,
  anchorRectFromClient,
  anchorRectLabel,
  anchorRectToStyle,
  anchorRegionLabel,
  applyTableCellStyles,
  buildTocEntries,
  canMergeRect,
  clampHeadingLevel,
  clampImageWidth,
  columnIndexToLabel,
  copyPlainText,
  createBlock,
  fileIconOf,
  filterMergesForSize,
  filterTocEntries,
  foldVisibleBlocks,
  footnoteNumbering,
  formatFileSize,
  formatMergeRange,
  imageAlignOf,
  imageCropLabel,
  imageCropOf,
  imageCropStyles,
  imageMaskOf,
  isImageFile,
  isPreviewableTextFile,
  mergeRectOf,
  normalizeColumnRatios,
  parseMergeRange,
  QUOTE_CONTAINER_STYLE_LABELS,
  quoteContainerStyleOf,
  rectIntersects,
  removeTableCellMerges,
  relativeTime,
  safeEmbedUrl,
  spansToHtml,
  subpageHideEmptyOf,
  subpageShowDepthOf,
  tableCellStyle,
  tableColWidths,
  tableMergeGrid,
  textOfSpans,
  tocConfigOf,
  TOC_STYLE_LABELS,
  type CellPos,
  type FootnoteNumbering,
  type ImageCommentPin,
  type TableMergeRect,
} from "./model";
import type {
  BlockType,
  CalloutTone,
  DocBlock,
  DocSubpageNode,
  DocTocEntry,
  EmbedKind,
  Footnote,
  ImageCommentRect,
  InlineSpan,
  Mention,
  Reminder,
} from "./types";

export interface DropTarget {
  blockId: string;
  position: "before" | "after";
}

export interface BlockBridge {
  readOnly: boolean;
  syncKey: number;
  focusRequest?: FocusRequest;
  activeBlockId: string | null;
  draggingBlockId: string | null;
  dropTarget: DropTarget | null;
  commentCounts: Map<string, number>;
  /** 图片区域评论标记（Batch 6）：blockId → 该图上的编号标记（1..n，含已解决）。 */
  imageCommentPins: Map<string, ImageCommentPin[]>;
  /** 评论面板点击「图片区域」定位时的闪烁矩形（nonce 变化触发重新播放动画）。 */
  imageFlash: { blockId: string; rect: ImageCommentRect; nonce: number } | null;
  /** 创建图片区域评论：body 为空 / 失败返回 false（调用方保留输入框）。 */
  addImageComment: (blockId: string, rect: ImageCommentRect, body: string) => Promise<boolean>;
  /** 点击图片标记：打开评论面板并高亮对应评论；rect 用于同时闪烁区域。 */
  openImageComment: (blockId: string, commentId: string, rect: ImageCommentRect) => void;
  /** 当前文档的目录条目：目录块按它渲染，点击可滚动定位到对应 heading。 */
  tocEntries: DocTocEntry[];
  locateBlock: (blockId: string) => void;
  registerEditor: (blockId: string, handle: InlineEditorHandle | null) => void;
  changeSpans: (blockId: string, spans: InlineSpan[]) => void;
  changeBlock: (blockId: string, patch: Partial<DocBlock>) => void;
  convertBlock: (blockId: string, type: BlockType, level?: number) => void;
  keyDown: (event: ReactKeyboardEvent<HTMLDivElement>, block: DocBlock, offsets: { start: number; end: number }) => boolean;
  pasteText: (block: DocBlock, text: string, offsets: { start: number; end: number }) => boolean;
  pasteImage?: (blockId: string, file: File) => void;
  openLinkDialog?: () => void;
  notify?: (message: string, kind?: "ok" | "error") => void;
  slash: (blockId: string, trigger: SlashTrigger | null) => void;
  openAddMenu: (blockId: string, anchor: HTMLElement) => void;
  openBlockMenu: (blockId: string, anchor: HTMLElement) => void;
  comment: (blockId: string) => void;
  dragStart: (blockId: string) => void;
  dragOverBlock: (blockId: string, position: "before" | "after") => void;
  dragEnd: () => void;
  drop: () => void;
  insertAfter: (blockId: string, block: DocBlock) => void;
  /** 修改分栏块的栏结构（新增/删除/切换栏数、栏内块由 BlockList 直接编辑）。 */
  changeColumns: (blockId: string, updater: (columns: DocBlock[][]) => DocBlock[][], widthRatios?: number[] | null) => void;
  /** 在折叠块 / 引用容器的子块末尾追加一个空段落（Batch 16 起容器复用）。 */
  appendChild: (toggleId: string) => void;
  focusBlock: (blockId: string, position: "start" | "end" | number) => void;
  promptImage: (blockId: string) => void;
  /** 打开图片裁剪弹层（Batch 4：四边滑杆 + 实时预览 + 蒙版）。 */
  promptImageCrop: (blockId: string) => void;
  promptBookmark: (blockId: string) => void;
  /** 打开文件选择器上传附件，并写入该 file 块。 */
  promptFile: (blockId: string) => void;
  /** 打开「视频 / 内嵌网页」地址弹窗。 */
  promptEmbed: (blockId: string) => void;
  /** 点击行内公式（打开编辑弹层）。 */
  editInlineEquation: (blockId: string, latex: string) => void;
  /** 点击公式块（打开编辑弹层）。 */
  editEquationBlock: (blockId: string) => void;
  /** 点击行内脚注（打开编辑 / 删除弹层，Batch 5）。 */
  editFootnote: (blockId: string, footnote: Footnote) => void;
  /** 点击行内提醒胶囊（普通点击切换完成状态；Shift+点击打开编辑弹层，Batch 5）。 */
  toggleReminder: (blockId: string, reminder: Reminder) => void;
  /** Shift+点击提醒胶囊：打开编辑 / 删除弹层（Batch 5）。 */
  editReminder: (blockId: string, reminder: Reminder) => void;
  /** 文档级脚注编号表（正文上标与文末脚注区一致，Batch 5）。 */
  footnoteNumbers: FootnoteNumbering;
  /** @文档 提及点击：切换到对应文档（@用户 仅提示）。 */
  openMentionDoc: (docId: string, title?: string) => void;
  openMentionUser: (name: string) => void;
  /** InlineEditor 输入 @ 时上报提及触发（null 关闭菜单）。 */
  mention: (blockId: string, trigger: MentionTrigger | null) => void;
  /** 当前文档的直接子页面（Batch 3，subpage_list 块实时渲染；Batch 9 可含一层 children）。 */
  subpages: DocSubpageNode[];
  subpagesLoading: boolean;
  /** 打开子页面（办公套件内切换文档）。 */
  openSubpage: (docId: string) => void;
  /** 新建子页面（创建文档 + 自动插入/刷新 subpage_list 块）。 */
  createSubpage: () => void;
  /** 打开 subpage_list 块的显示设置弹层（Batch 9：显示层级 / 空态隐藏）。 */
  openSubpageSettings: (blockId: string, anchor: HTMLElement) => void;
  /** 打开目录块设置弹层（Batch 10：层级 / 隐藏标题 / 页码 / 样式）。 */
  openTocSettings: (blockId: string, anchor: HTMLElement) => void;
  /** 当前被多选高亮的块 id（Batch 9 块多选批量操作）。 */
  selectedBlockIds: Set<string>;
  /**
   * 已折叠的标题块 id（Batch 15，会话级 UI 状态，不写库）：折叠后隐藏其下所有
   * 层级更深的块，直到下一个同级或更高级标题；被隐藏块仍参与多选 / 复制 / 移动。
   */
  foldedHeadingIds: Set<string>;
  /** 折叠 / 展开标题（Batch 15）：只改本地 UI 状态，不发写请求。 */
  toggleHeadingFold: (blockId: string) => void;
}

const CALLOUT_TONE: Record<string, string> = {
  blue: "doc-callout-blue",
  green: "doc-callout-green",
  yellow: "doc-callout-yellow",
  red: "doc-callout-red",
  purple: "doc-callout-purple",
  gray: "doc-callout-gray",
  cyan: "doc-callout-cyan",
  teal: "doc-callout-teal",
  lime: "doc-callout-lime",
  orange: "doc-callout-orange",
  pink: "doc-callout-pink",
  indigo: "doc-callout-indigo",
  brown: "doc-callout-brown",
  slate: "doc-callout-slate",
};

const CALLOUT_TONE_SWATCHES: Array<{ tone: CalloutTone; label: string; bg: string }> = [
  { tone: "blue", label: "飞书蓝", bg: "#e8f0ff" },
  { tone: "cyan", label: "晴空青", bg: "#e6f7fb" },
  { tone: "teal", label: "碧水绿", bg: "#e6f7f4" },
  { tone: "green", label: "翠竹绿", bg: "#e7f6ec" },
  { tone: "lime", label: "新芽绿", bg: "#f1f9e6" },
  { tone: "yellow", label: "暖阳黄", bg: "#fdf5e3" },
  { tone: "orange", label: "琥珀橙", bg: "#fff1e6" },
  { tone: "red", label: "珊瑚红", bg: "#fdecec" },
  { tone: "pink", label: "樱花粉", bg: "#fdeaf3" },
  { tone: "purple", label: "丁香紫", bg: "#f2ecfd" },
  { tone: "indigo", label: "靛青蓝", bg: "#eceefe" },
  { tone: "brown", label: "摩卡棕", bg: "#f5eee8" },
  { tone: "slate", label: "雾霭蓝灰", bg: "#edf1f5" },
  { tone: "gray", label: "中性灰", bg: "#f2f4f6" },
];

const CALLOUT_EMOJIS = [
  "💡", "📌", "⚠️", "✅", "🔥", "📝", "🎯", "🚀",
  "💬", "📣", "🛠", "📊", "🧠", "⭐", "🔒", "📅",
  "🧪", "🎉", "❓", "🧭", "🏆", "🔔", "🧩", "📎",
];

/** 表格单元格底色 / 文字颜色候选（与服务端颜色白名单兼容）。 */
const TABLE_BG_COLORS = ["#fff3b0", "#dcefe2", "#e8f0ff", "#fbe3df", "#e8e0f4", "#f2f4f6"];
const TABLE_TEXT_COLORS = ["#0e1116", "#3370ff", "#2f7a5a", "#a2701c", "#b0433d", "#7c4dff"];

function numberedIndex(blocks: DocBlock[], index: number): number {
  const indent = blocks[index]?.indent ?? 0;
  let count = 1;
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const block = blocks[cursor];
    if (block.type === "numbered_list" && (block.indent ?? 0) === indent) count += 1;
    else if (block.type === "numbered_list" || block.type === "bulleted_list" || block.type === "todo") continue;
    else break;
  }
  return count;
}

function blockIndentStyle(block: DocBlock): CSSProperties | undefined {
  const indent = block.indent ?? 0;
  const align = block.type !== "image" ? block.align : undefined;
  if (!indent && !align) return undefined;
  return {
    ...(indent ? { marginLeft: indent * 26 } : {}),
    ...(align ? { textAlign: align } : {}),
  };
}

// ------------------------------------------------------------- 代码块（高亮）
//
// 用「透明 textarea 覆盖在高亮 pre 之上」实现可编辑的语法高亮：
// textarea 负责输入/光标/选区，pre 负责展示 token 颜色；两者字体度量、
// padding 完全一致并通过 onScroll 同步滚动。这样不需要 contentEditable
// 解析高亮 DOM，也不会破坏 IME / 撤销栈。

const LANGUAGE_LABELS: Record<string, string> = {
  text: "纯文本",
  typescript: "TypeScript",
  javascript: "JavaScript",
  json: "JSON",
  python: "Python",
  bash: "Bash",
  sql: "SQL",
  html: "HTML",
  css: "CSS",
  go: "Go",
  rust: "Rust",
  java: "Java",
  c: "C",
  cpp: "C++",
  yaml: "YAML",
  markdown: "Markdown",
  xml: "XML",
};

function DiagramBlockView({ block, bridge }: { block: DocBlock; bridge: BlockBridge }) {
  const source = block.text ?? "";
  const [mode, setMode] = useState<"preview" | "split" | "code">(() => (source.trim() ? "split" : "split"));
  const [zoom, setZoom] = useState(100);
  const [copied, setCopied] = useState(false);
  const rendered = renderMermaidSvg(source);
  const copy = async () => {
    const ok = await copyPlainText(source);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="doc-mermaid" data-testid="doc-mermaid" data-diagram-kind={rendered.kind}>
      <div className="doc-mermaid-head">
        <select
          className="doc-code-lang"
          data-testid="doc-code-language"
          value="mermaid"
          title="图表或代码语言"
          aria-label="代码语言"
          onChange={(event) => bridge.changeBlock(block.id, { language: event.target.value })}
        >
          <option value="mermaid">流程图 / Mermaid</option>
          {CODE_LANGUAGES.map((code) => (
            <option key={code} value={code}>
              {LANGUAGE_LABELS[code] ?? code}
            </option>
          ))}
        </select>
        <div className="doc-mermaid-templates" role="group" aria-label="图表模板">
          {(Object.keys(MERMAID_TEMPLATES) as DiagramKind[]).map((kind) => (
            <button
              key={kind}
              type="button"
              className={`doc-mini-btn ${rendered.kind === kind ? "active" : ""}`}
              data-testid={`doc-mermaid-tpl-${kind}`}
              title={`套用${MERMAID_TEMPLATES[kind].label}模板`}
              onClick={() => bridge.changeBlock(block.id, { text: MERMAID_TEMPLATES[kind].code })}
            >
              {MERMAID_TEMPLATES[kind].label}
            </button>
          ))}
        </div>
        <span className="doc-code-head-spacer" aria-hidden />
        <div className="doc-mermaid-modes" role="group" aria-label="视图模式">
          {(
            [
              ["preview", "预览"],
              ["split", "分栏"],
              ["code", "源码"],
            ] as const
          ).map(([m, label]) => (
            <button
              key={m}
              type="button"
              className={`doc-mini-btn ${mode === m ? "active" : ""}`}
              data-testid={`doc-mermaid-mode-${m}`}
              onClick={() => setMode(m)}
            >
              {label}
            </button>
          ))}
        </div>
        {mode !== "code" ? (
          <div className="doc-mermaid-zoom">
            <button
              type="button"
              className="doc-mini-btn"
              title="缩小"
              onClick={() => setZoom((z) => Math.max(50, z - 15))}
            >
              −
            </button>
            <button type="button" className="doc-mini-btn" title="重置缩放" onClick={() => setZoom(100)}>
              {zoom}%
            </button>
            <button
              type="button"
              className="doc-mini-btn"
              title="放大"
              onClick={() => setZoom((z) => Math.min(200, z + 15))}
            >
              +
            </button>
          </div>
        ) : null}
        <button
          type="button"
          className="doc-mini-btn doc-code-copy"
          data-testid="doc-code-copy"
          title="复制 Mermaid 源码"
          onClick={() => void copy()}
        >
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <div className={`doc-mermaid-body mode-${mode}`}>
        {mode !== "preview" ? (
          <textarea
            className="doc-mermaid-input"
            data-testid="doc-mermaid-input"
            value={source}
            spellCheck={false}
            aria-label="Mermaid 图表源码"
            placeholder={"输入 Mermaid 语法，例如：\nflowchart LR\n  A[开始] --> B{判断}\n  B -->|通过| C[完成]"}
            rows={Math.max(5, Math.min(16, source.split("\n").length + 1))}
            onChange={(event) => bridge.changeBlock(block.id, { text: event.target.value })}
          />
        ) : null}
        {mode !== "code" ? (
          <div className="doc-mermaid-canvas" data-testid="doc-mermaid-svg">
            <div
              className="doc-mermaid-zoom-inner"
              style={{ transform: zoom === 100 ? undefined : `scale(${zoom / 100})`, transformOrigin: "top center" }}
              dangerouslySetInnerHTML={{ __html: rendered.svg }}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function CodeBlockView({ block, bridge }: { block: DocBlock; bridge: BlockBridge }) {
  if ((block.language ?? "").trim().toLowerCase() === "mermaid") {
    return <DiagramBlockView block={block} bridge={bridge} />;
  }
  const [copied, setCopied] = useState(false);
  const preRef = useRef<HTMLPreElement | null>(null);
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const language = normalizeCodeLanguage(block.language);
  const source = block.text ?? "";
  const tokens = tokenizeCode(source, language);
  const syncScroll = () => {
    if (!preRef.current || !textRef.current) return;
    preRef.current.scrollTop = textRef.current.scrollTop;
    preRef.current.scrollLeft = textRef.current.scrollLeft;
  };
  useEffect(() => {
    // 内容/语言变化后（外部同步、撤销、语言切换）重新对齐滚动位置。
    syncScroll();
  }, [source, language]);
  const copy = async () => {
    const ok = await copyPlainText(source);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="doc-code" data-testid="doc-code">
      <div className="doc-code-head">
        <select
          className="doc-code-lang"
          data-testid="doc-code-language"
          value={language}
          title="代码语言（支持 14 种语法高亮及 Mermaid 图表）"
          aria-label="代码语言"
          onChange={(event) => bridge.changeBlock(block.id, { language: event.target.value })}
        >
          {CODE_LANGUAGES.map((code) => (
            <option key={code} value={code}>
              {LANGUAGE_LABELS[code] ?? code}
            </option>
          ))}
          <option value="mermaid">流程图 / Mermaid</option>
        </select>
        <span className="doc-code-head-hint">{tokens.filter((token) => token.type !== "plain").length ? "已高亮" : "纯文本"}</span>
        <span className="doc-code-head-spacer" aria-hidden />
        <button
          type="button"
          className="doc-mini-btn doc-code-copy"
          data-testid="doc-code-copy"
          title="复制代码"
          aria-label="复制代码"
          onClick={() => void copy()}
        >
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <div className="doc-code-body">
        <pre className="doc-code-highlight" aria-hidden="true" ref={preRef}>
          <code>
            {tokens.map((token, index) =>
              token.type === "plain" ? (
                <span key={index}>{token.text}</span>
              ) : (
                <span key={index} className={`doc-hl-${token.type}`}>
                  {token.text}
                </span>
              ),
            )}
          </code>
        </pre>
        <textarea
          ref={textRef}
          className="doc-code-input"
          data-testid="doc-code-input"
          value={source}
          spellCheck={false}
          aria-label="代码内容"
          placeholder="输入代码…"
          onChange={(event) => bridge.changeBlock(block.id, { text: event.target.value })}
          onScroll={syncScroll}
          rows={Math.max(2, source.split("\n").length + 1)}
        />
      </div>
    </div>
  );
}

// --------------------------------------------------------- 公式块（Batch 2）

/**
 * 公式块：KaTeX 渲染（displayMode），点击渲染区或「编辑公式」打开编辑弹层。
 * 编辑弹层在 Editor.tsx 里（latex 输入 + 实时预览，data-testid="doc-equation-edit"）。
 */
function EquationBlockView({ block, bridge }: { block: DocBlock; bridge: BlockBridge }) {
  const latex = block.latex ?? "";
  return (
    <div
      className="doc-equation"
      data-testid="doc-equation-block"
      data-latex={latex}
      title="点击编辑公式"
      onClick={() => bridge.editEquationBlock(block.id)}
    >
      <div
        className="doc-equation-render"
        data-testid="doc-equation-render"
        dangerouslySetInnerHTML={{ __html: renderEquationHtml(latex, true) }}
      />
      <div className="doc-equation-bar">
        <span className="doc-equation-label" aria-hidden>
          Σ
        </span>
        <code className="doc-equation-source">{latex || "（空公式）"}</code>
        <button
          type="button"
          className="doc-mini-btn"
          data-testid="doc-equation-edit-toggle"
          onClick={(event) => {
            event.stopPropagation();
            bridge.editEquationBlock(block.id);
          }}
        >
          编辑公式
        </button>
      </div>
    </div>
  );
}

// --------------------------------------------------------- 图片增强（Batch 2）

/**
 * 图片块：宽度百分比（1–100，拖拽手柄或 25/50/75/100 预设）、左/中/右对齐、
 * 图片下方说明文字。拖拽时本地预览，pointerup 才写回模型（一次自动保存）。
 *
 * Batch 6：图片区域评论标注 —— 工具条「框选评论」在图片上进入拖拽框选模式，
 * 松开后弹出轻量评论输入框，提交创建带 anchor 的评论；图片上按线程顺序渲染
 * 1..n 编号标记（已解决显示 ✓ 且置灰），右上角显示未解决数量徽标。
 */
function ImageBlockView({ block, bridge }: { block: DocBlock; bridge: BlockBridge }) {
  const figureRef = useRef<HTMLElement | null>(null);
  const areaRef = useRef<HTMLSpanElement | null>(null);
  const dragRef = useRef<{ startX: number; startPercent: number; containerWidth: number; last: number } | null>(null);
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const storedWidth = clampImageWidth(block.width) ?? 100;
  const width = previewWidth ?? storedWidth;
  const align = imageAlignOf(block.align);
  // Batch 4：裁剪 / 蒙版（比例近似）在编辑器内实时生效。
  const cropStyles = imageCropStyles(block);
  const crop = imageCropOf(block);
  const mask = imageMaskOf(block.mask);
  // Batch 6：图片区域评论状态。
  const regionStartRef = useRef<{ x: number; y: number } | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [composer, setComposer] = useState<ImageCommentRect | null>(null);
  const [composerBody, setComposerBody] = useState("");
  const [composerSending, setComposerSending] = useState(false);
  const pins = bridge.imageCommentPins.get(block.id) ?? [];
  const unresolvedPins = pins.filter((pin) => !pin.resolved).length;
  const flash = bridge.imageFlash && bridge.imageFlash.blockId === block.id ? bridge.imageFlash : null;

  const beginResize = (event: ReactPointerEvent<HTMLSpanElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const containerWidth = figureRef.current?.clientWidth ?? 600;
    dragRef.current = { startX: event.clientX, startPercent: storedWidth, containerWidth, last: storedWidth };
    setPreviewWidth(storedWidth);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const moveResize = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const delta = ((event.clientX - drag.startX) / Math.max(1, drag.containerWidth)) * 100;
    drag.last = Math.max(1, Math.min(100, Math.round(drag.startPercent + delta)));
    setPreviewWidth(drag.last);
  };
  const endResize = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    setPreviewWidth(null);
    if (drag && drag.last !== storedWidth) bridge.changeBlock(block.id, { width: drag.last });
  };

  // ------------------------------------------------ 图片区域评论（Batch 6）
  const areaBounds = () => areaRef.current?.getBoundingClientRect() ?? null;
  const pointInArea = (clientX: number, clientY: number) => {
    const bounds = areaBounds();
    if (!bounds) return null;
    return {
      x: Math.max(0, Math.min(bounds.width, clientX - bounds.left)),
      y: Math.max(0, Math.min(bounds.height, clientY - bounds.top)),
    };
  };
  const beginRegion = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const point = pointInArea(event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    event.stopPropagation();
    regionStartRef.current = { x: event.clientX, y: event.clientY };
    setSelection({ left: point.x, top: point.y, width: 0, height: 0 });
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const moveRegion = (event: ReactPointerEvent<HTMLSpanElement>) => {
    if (!regionStartRef.current) return;
    const start = pointInArea(regionStartRef.current.x, regionStartRef.current.y);
    const current = pointInArea(event.clientX, event.clientY);
    if (!start || !current) return;
    setSelection({
      left: Math.min(start.x, current.x),
      top: Math.min(start.y, current.y),
      width: Math.abs(current.x - start.x),
      height: Math.abs(current.y - start.y),
    });
  };
  const endRegion = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const start = regionStartRef.current;
    regionStartRef.current = null;
    setSelection(null);
    setSelecting(false);
    if (!start) return;
    const rect = anchorRectFromClient(start, { x: event.clientX, y: event.clientY }, areaBounds());
    if (rect) {
      setComposer(rect);
      setComposerBody("");
    }
  };
  // 框选 / 输入时 Esc 只取消当前交互，不冒泡去关闭评论面板。
  useEffect(() => {
    if (!selecting && !composer) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      regionStartRef.current = null;
      setSelecting(false);
      setSelection(null);
      setComposer(null);
      setComposerBody("");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [selecting, composer]);
  const toggleSelect = () => {
    setComposer(null);
    setComposerBody("");
    regionStartRef.current = null;
    setSelection(null);
    setSelecting((value) => !value);
  };
  const submitImageComment = async () => {
    const text = composerBody.trim();
    if (!text || composerSending || !composer) return;
    setComposerSending(true);
    try {
      const created = await bridge.addImageComment(block.id, composer, text);
      if (created) {
        setComposer(null);
        setComposerBody("");
      }
    } finally {
      setComposerSending(false);
    }
  };
  const composerStyle = composer
    ? {
        // 靠右的框把输入框向左收，避免超出画布 / 视口。
        left: `${Math.round(Math.min(composer.x, 0.62) * 100)}%`,
        top: `${Math.round(Math.min(composer.y + composer.h, 0.78) * 100)}%`,
      }
    : undefined;

  return (
    <figure
      ref={figureRef}
      className={`doc-image doc-image-${align}`}
      data-testid="doc-image"
      data-align={align}
      data-width={width}
      style={{ textAlign: align }}
    >
      {block.src ? (
        <div className="doc-image-frame" style={{ textAlign: align }}>
          <span className="doc-image-holder" ref={areaRef} style={{ width: `${width}%` }}>
            {cropStyles ? (
              <span className="doc-image-crop" style={cropStyles.frame}>
                <span className="doc-image-crop-inner" style={cropStyles.inner}>
                  <img
                    src={block.src}
                    alt={block.alt ?? ""}
                    loading="lazy"
                    draggable={false}
                    style={cropStyles.img}
                  />
                </span>
              </span>
            ) : (
              <img src={block.src} alt={block.alt ?? ""} loading="lazy" draggable={false} />
            )}
            {unresolvedPins ? (
              <span
                className="doc-image-comment-count"
                data-testid="doc-image-comment-count"
                title={`${unresolvedPins} 条未解决的图片区域评论`}
                aria-label={`${unresolvedPins} 条未解决的图片区域评论`}
              >
                💬 {unresolvedPins}
              </span>
            ) : null}
            <span
              className={`doc-image-comment-layer ${selecting ? "selecting" : ""}`}
              data-testid="doc-image-comment-layer"
              {...(selecting
                ? {
                    onPointerDown: beginRegion,
                    onPointerMove: moveRegion,
                    onPointerUp: endRegion,
                    onPointerCancel: endRegion,
                  }
                : {})}
            >
              {pins.map((pin: ImageCommentPin) => (
                <button
                  key={pin.commentId}
                  type="button"
                  className={`doc-image-comment-pin ${pin.resolved ? "resolved" : ""}`}
                  data-testid="doc-image-comment-pin"
                  data-comment-id={pin.commentId}
                  data-number={pin.number}
                  data-resolved={pin.resolved ? "1" : "0"}
                  style={anchorRectCenterStyle(pin.rect)}
                  title={`${anchorRegionLabel(pin.number)}${pin.resolved ? "（已解决）" : ""} · ${pin.author}：${pin.body.slice(0, 80)}`}
                  aria-label={`${anchorRegionLabel(pin.number)}：${pin.body.slice(0, 40)}`}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    bridge.openImageComment(block.id, pin.commentId, pin.rect);
                  }}
                >
                  {pin.resolved ? "✓" : pin.number}
                </button>
              ))}
              {selection ? (
                <span
                  className="doc-image-comment-selection"
                  data-testid="doc-image-comment-selection"
                  style={{
                    left: `${selection.left}px`,
                    top: `${selection.top}px`,
                    width: `${selection.width}px`,
                    height: `${selection.height}px`,
                  }}
                />
              ) : null}
              {flash ? (
                <span
                  key={flash.nonce}
                  className="doc-image-comment-flash"
                  data-testid="doc-image-comment-flash"
                  style={anchorRectToStyle(flash.rect)}
                />
              ) : null}
              {selecting ? (
                <span className="doc-image-comment-hint" data-testid="doc-image-comment-hint">
                  拖拽框选要评论的图片区域（Esc 取消）
                </span>
              ) : null}
              {composer ? (
                <span
                  className="doc-image-comment-composer"
                  data-testid="doc-image-comment-composer"
                  style={composerStyle}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  <span className="doc-image-comment-composer-head">
                    {anchorRegionLabel(pins.length + 1)} · {anchorRectLabel(composer)}
                  </span>
                  <textarea
                    className="office-input doc-textarea"
                    data-testid="doc-image-comment-input"
                    rows={2}
                    value={composerBody}
                    placeholder="评论这个图片区域…（Ctrl/⌘ + Enter 发表）"
                    aria-label="图片区域评论内容"
                    autoFocus
                    onChange={(event) => setComposerBody(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        setComposer(null);
                        setComposerBody("");
                      } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                        event.preventDefault();
                        void submitImageComment();
                      }
                    }}
                  />
                  <span className="doc-image-comment-composer-actions">
                    <button
                      type="button"
                      className="office-btn ghost"
                      data-testid="doc-image-comment-cancel"
                      onClick={() => {
                        setComposer(null);
                        setComposerBody("");
                      }}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="office-btn primary"
                      data-testid="doc-image-comment-submit"
                      disabled={!composerBody.trim() || composerSending}
                      onClick={() => void submitImageComment()}
                    >
                      {composerSending ? "发送中…" : "发表评论"}
                    </button>
                  </span>
                </span>
              ) : null}
            </span>
            <span
              className="doc-image-resize"
              data-testid="doc-image-resize"
              role="separator"
              aria-orientation="vertical"
              aria-label={`拖拽调整图片宽度（当前 ${width}%）`}
              title="拖拽调整宽度"
              onPointerDown={beginResize}
              onPointerMove={moveResize}
              onPointerUp={endResize}
              onPointerCancel={endResize}
            />
          </span>
        </div>
      ) : (
        <button type="button" className="doc-image-empty" onClick={() => bridge.promptImage(block.id)}>
          🖼 上传图片或填写图片 URL
        </button>
      )}
      <figcaption className="doc-image-caption">
        <input
          className="doc-image-caption-input"
          data-testid="doc-image-caption"
          value={block.caption ?? ""}
          maxLength={MAX_IMAGE_CAPTION}
          placeholder="图片说明（可选，显示在图片下方）"
          aria-label="图片说明"
          onChange={(event) => bridge.changeBlock(block.id, { caption: event.target.value })}
        />
      </figcaption>
      <div className="doc-image-toolbar" data-testid="doc-image-toolbar">
        <span className="doc-image-toolbar-label">宽度</span>
        {IMAGE_WIDTH_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            className={`doc-mini-btn ${storedWidth === preset ? "active" : ""}`}
            data-testid={`doc-image-width-${preset}`}
            title={`宽度 ${preset}%`}
            aria-label={`宽度 ${preset}%`}
            onClick={() => bridge.changeBlock(block.id, { width: preset })}
          >
            {preset}%
          </button>
        ))}
        <span className="doc-table-divider" aria-hidden />
        <span className="doc-image-toolbar-label">对齐</span>
        {(["left", "center", "right"] as const).map((value) => (
          <button
            key={value}
            type="button"
            className={`doc-mini-btn ${align === value ? "active" : ""}`}
            data-testid={`doc-image-align-${value}`}
            title={value === "left" ? "左对齐" : value === "center" ? "居中" : "右对齐"}
            aria-label={value === "left" ? "左对齐" : value === "center" ? "居中" : "右对齐"}
            onClick={() => bridge.changeBlock(block.id, { align: value })}
          >
            {value === "left" ? "⇤" : value === "center" ? "↔" : "⇥"}
          </button>
        ))}
        <span className="doc-table-divider" aria-hidden />
        <button
          type="button"
          className={`doc-mini-btn ${crop ? "active" : ""}`}
          data-testid="doc-image-crop"
          title="裁剪图片 / 设置蒙版"
          aria-label="裁剪图片"
          onClick={() => bridge.promptImageCrop(block.id)}
        >
          裁剪
        </button>
        {crop ? (
          <button
            type="button"
            className="doc-mini-btn"
            data-testid="doc-image-crop-reset"
            title={`重置裁剪（当前：${imageCropLabel(crop)}）`}
            aria-label="重置裁剪"
            onClick={() => bridge.changeBlock(block.id, { crop: undefined, mask: mask === "rect" ? undefined : mask })}
          >
            重置裁剪
          </button>
        ) : null}
        <span className="doc-image-toolbar-label">蒙版</span>
        {IMAGE_MASKS.map((value) => (
          <button
            key={value}
            type="button"
            className={`doc-mini-btn ${mask === value ? "active" : ""}`}
            data-testid={`doc-image-mask-${value}`}
            title={`蒙版：${IMAGE_MASK_LABELS[value]}`}
            aria-label={`蒙版 ${IMAGE_MASK_LABELS[value]}`}
            onClick={() => bridge.changeBlock(block.id, { mask: value === "rect" ? undefined : value })}
          >
            {IMAGE_MASK_LABELS[value]}
          </button>
        ))}
        <span className="doc-table-divider" aria-hidden />
        <button
          type="button"
          className={`doc-mini-btn ${selecting ? "active" : ""}`}
          data-testid="doc-image-comment"
          title="在图片上框选一块区域并发表评论（也可点击已有编号查看评论）"
          aria-label="框选评论"
          aria-pressed={selecting}
          disabled={!block.src}
          onClick={toggleSelect}
        >
          {selecting ? "取消框选" : "框选评论"}
        </button>
        <input
          className="doc-image-alt"
          data-testid="doc-image-alt"
          value={block.alt ?? ""}
          placeholder="替代文本（alt）"
          aria-label="图片替代文本"
          onChange={(event) => bridge.changeBlock(block.id, { alt: event.target.value })}
        />
        <button type="button" className="doc-mini-btn" onClick={() => bridge.promptImage(block.id)} title="上传本地图片或修改图片地址">
          换图 / 上传
        </button>
      </div>
    </figure>
  );
}

// ------------------------------------------------------------- 文件 / 附件块

function FileBlockView({ block, bridge }: { block: DocBlock; bridge: BlockBridge }) {
  const [preview, setPreview] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const url = block.url ?? "";
  const name = block.name || "附件";
  const image = isImageFile(block);
  const textPreviewable = isPreviewableTextFile(block);
  const sizeLabel = formatFileSize(block.size);
  const showPreview = async () => {
    if (preview !== null) {
      setPreview(null);
      return;
    }
    if (!url) return;
    setPreviewing(true);
    setPreviewError(null);
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      setPreview(text.replace(/\u0000/g, "").slice(0, 4_000));
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : "预览失败");
    } finally {
      setPreviewing(false);
    }
  };
  return (
    <div className="doc-file" data-testid="doc-file">
      <div className="doc-file-row">
        <span className="doc-file-icon" aria-hidden>
          {fileIconOf(name)}
        </span>
        {url ? (
          <a className="doc-file-name" href={url} target="_blank" rel="noopener noreferrer" download={name} title="打开 / 下载附件">
            {name}
          </a>
        ) : (
          <button type="button" className="doc-file-empty" onClick={() => bridge.promptFile(block.id)}>
            选择附件上传（pdf / docx / xlsx / pptx / zip / txt / csv / md / 图片，≤20MB）
          </button>
        )}
        {url ? (
          <span className="doc-file-meta">
            {sizeLabel}
            {block.mime && block.mime !== "application/octet-stream" ? ` · ${block.mime}` : ""}
          </span>
        ) : null}
        <span className="doc-file-actions">
          {url ? (
            <>
              <a className="doc-mini-btn" data-testid="doc-file-download" href={url} download={name} target="_blank" rel="noopener noreferrer">
                下载
              </a>
              {textPreviewable ? (
                <button type="button" className="doc-mini-btn" onClick={() => void showPreview()} disabled={previewing}>
                  {preview !== null ? "收起预览" : previewing ? "加载中…" : "预览"}
                </button>
              ) : null}
              <button type="button" className="doc-mini-btn" onClick={() => bridge.promptFile(block.id)} title="重新选择文件">
                替换
              </button>
            </>
          ) : null}
          <input
            className="doc-file-name-input"
            value={block.name ?? ""}
            placeholder="附件名称"
            aria-label="附件名称"
            onChange={(event) => bridge.changeBlock(block.id, { name: event.target.value })}
          />
        </span>
      </div>
      {image && url ? <img className="doc-file-image" src={url} alt={name} loading="lazy" /> : null}
      {preview !== null ? (
        <pre className="doc-file-preview" data-testid="doc-file-preview">
          {preview}
        </pre>
      ) : null}
      {previewError ? <div className="doc-file-error">预览失败：{previewError}</div> : null}
    </div>
  );
}

// --------------------------------------------------------- 视频 / 内嵌网页块

function EmbedBlockView({ block, bridge }: { block: DocBlock; bridge: BlockBridge }) {
  const url = safeEmbedUrl(block.url);
  const kind: EmbedKind = block.kind === "video" ? "video" : "web";
  return (
    <div className="doc-embed" data-testid="doc-embed" data-kind={kind}>
      <div className="doc-embed-frame">
        {url ? (
          <iframe
            className="doc-embed-iframe"
            data-testid="doc-embed-iframe"
            src={url}
            title={block.title || (kind === "video" ? "内嵌视频" : "内嵌网页")}
            loading="lazy"
            referrerPolicy="no-referrer"
            sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
            allowFullScreen
          />
        ) : (
          <button type="button" className="doc-embed-empty" onClick={() => bridge.promptEmbed(block.id)}>
            🎬 设置视频 / 网页链接（仅支持 http(s)，如 B 站、YouTube、优酷或任意可嵌入网页）
          </button>
        )}
      </div>
      <div className="doc-embed-bar">
        <span className="doc-embed-kind" aria-hidden>
          {kind === "video" ? "🎬" : "🌐"}
        </span>
        <input
          className="doc-embed-title"
          value={block.title ?? ""}
          placeholder="内嵌标题（可选）"
          aria-label="内嵌标题"
          onChange={(event) => bridge.changeBlock(block.id, { title: event.target.value })}
        />
        <span className="doc-embed-url" title={url ?? ""}>
          {url ?? "未设置链接"}
        </span>
        <button type="button" className="doc-mini-btn" onClick={() => bridge.promptEmbed(block.id)}>
          修改链接
        </button>
      </div>
    </div>
  );
}

function Gutter({
  block,
  bridge,
}: {
  block: DocBlock;
  bridge: BlockBridge;
}) {
  if (bridge.readOnly) return null;
  const commentCount = bridge.commentCounts.get(block.id) ?? 0;
  return (
    <div className="doc-gutter" aria-hidden={false}>
      <button
        type="button"
        className="doc-gutter-btn"
        title="在下方添加块"
        aria-label="在下方添加块"
        onClick={(event) => bridge.openAddMenu(block.id, event.currentTarget)}
      >
        +
      </button>
      <button
        type="button"
        className="doc-gutter-btn doc-gutter-drag"
        title="拖动排序 / 块操作"
        aria-label="拖动排序或打开块操作"
        draggable
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", block.id);
          bridge.dragStart(block.id);
        }}
        onDragEnd={() => bridge.dragEnd()}
        onClick={(event) => bridge.openBlockMenu(block.id, event.currentTarget)}
      >
        ⠿
      </button>
      <button
        type="button"
        className={`doc-gutter-btn ${commentCount ? "has-comments" : ""}`}
        title={commentCount ? `${commentCount} 条评论` : "评论"}
        aria-label="评论"
        onClick={() => bridge.comment(block.id)}
      >
        💬{commentCount ? <span className="doc-gutter-count">{commentCount}</span> : null}
      </button>
    </div>
  );
}

interface BlockRowProps {
  block: DocBlock;
  index: number;
  blocks: DocBlock[];
  depth: number;
  bridge: BlockBridge;
  /** Batch 15：该标题是否已折叠 / 其下被隐藏的块数（仅 heading 行有值）。 */
  folded?: boolean;
  foldCount?: number;
}

/**
 * 子页面列表块（Batch 3 / Batch 9）：按当前文档的 parentId 子页面实时渲染；
 * showDepth=2 时在每个直接子页面下列出一层孙页面，hideEmpty=true 且没有子页面时
 * 整个块不渲染。齿轮按钮打开显示设置弹层（Editor 渲染，data-testid="doc-subpages-settings"）。
 */
function SubpageItemList({
  items,
  depth,
  showChildren,
  bridge,
}: {
  items: DocSubpageNode[];
  depth: number;
  showChildren: boolean;
  bridge: BlockBridge;
}) {
  return (
    <ul className={`doc-subpage-items ${depth > 1 ? "doc-subpage-children" : ""}`} data-depth={depth}>
      {items.map((item) => (
        <li key={item.id}>
          <button
            type="button"
            className="doc-subpage-item"
            data-testid="docs-subpage-item"
            data-id={item.id}
            data-depth={depth}
            title={item.title || "未命名文档"}
            onClick={() => bridge.openSubpage(item.id)}
          >
            <span className="doc-subpage-icon" aria-hidden>
              {item.icon ?? "📄"}
            </span>
            <span className="doc-subpage-name">{item.title || "未命名文档"}</span>
            <span className="doc-subpage-meta">{relativeTime(item.updatedAt)}</span>
          </button>
          {showChildren && item.children?.length ? (
            <SubpageItemList items={item.children} depth={depth + 1} showChildren bridge={bridge} />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function SubpageListView({ block, bridge }: { block: DocBlock; bridge: BlockBridge }) {
  const showDepth = subpageShowDepthOf(block);
  const hideEmpty = subpageHideEmptyOf(block);
  const hasSubpages = bridge.subpages.length > 0;
  // Batch 9：空态隐藏设置——没有子页面时整块不渲染（可在块菜单 / 设置弹层里恢复）。
  if (!hasSubpages && hideEmpty) return null;
  return (
    <div
      className="doc-subpages"
      data-testid="docs-subpage-list"
      data-show-depth={showDepth}
      data-hide-empty={hideEmpty ? "1" : "0"}
    >
      <div className="doc-subpages-head">
        <span className="doc-subpages-title" aria-hidden>
          🗂 子页面
        </span>
        <span className="doc-subpages-count">{bridge.subpages.length}</span>
        {showDepth === 2 ? <span className="doc-subpages-depth-tag">2 层</span> : null}
        <button
          type="button"
          className="doc-mini-btn doc-subpages-settings-toggle"
          data-testid="doc-subpages-settings-toggle"
          title="子页面列表设置（显示层级 / 空态隐藏）"
          aria-label="子页面列表设置"
          onClick={(event) => bridge.openSubpageSettings(block.id, event.currentTarget)}
        >
          ⚙
        </button>
      </div>
      {bridge.subpagesLoading ? (
        <div className="doc-subpages-empty">正在加载子页面…</div>
      ) : !hasSubpages ? (
        <div className="doc-subpages-empty" data-testid="docs-subpage-empty">
          <span>还没有子页面。</span>
          <button
            type="button"
            className="office-btn ghost"
            data-testid="docs-subpage-create"
            onClick={() => bridge.createSubpage()}
          >
            ＋ 新建子页面
          </button>
        </div>
      ) : (
        <SubpageItemList items={bridge.subpages} depth={1} showChildren={showDepth === 2} bridge={bridge} />
      )}
      <button
        type="button"
        className="doc-mini-btn doc-subpages-add"
        data-testid="docs-subpage-add"
        onClick={() => bridge.createSubpage()}
      >
        ＋ 新建子页面
      </button>
    </div>
  );
}

export function BlockRow({ block, index, blocks, depth, bridge, folded = false, foldCount = 0 }: BlockRowProps) {
  const dropActive = bridge.dropTarget?.blockId === block.id;
  const selected = bridge.selectedBlockIds.has(block.id);
  const draggable = !bridge.readOnly;
  // 高亮块图标与 14 色弹层
  const [calloutPickerOpen, setCalloutPickerOpen] = useState(false);
  // 表格区域选择：点选一个单元格作为锚点，Shift+点击另一个扩展为矩形选区。
  const [cellAnchor, setCellAnchor] = useState<CellPos | null>(null);
  const [cellFocus, setCellFocus] = useState<CellPos | null>(null);
  // 列宽拖拽：拖动期间用本地宽度预览，pointerup 时才写回模型（避免每次 move 都保存）。
  const [dragWidths, setDragWidths] = useState<number[] | null>(null);
  const widthDragRef = useRef<{ startX: number; widths: number[]; col: number } | null>(null);
  const tableWrapRef = useRef<HTMLDivElement | null>(null);
  const inlineProps = {
    blockId: block.id,
    readOnly: bridge.readOnly,
    spans: block.spans ?? [],
    footnoteNumbers: bridge.footnoteNumbers,
    register: bridge.registerEditor,
    onChange: (spans: InlineSpan[]) => bridge.changeSpans(block.id, spans),
    onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>, offsets: { start: number; end: number }) =>
      bridge.keyDown(event, block, offsets),
    onPasteText: (text: string, offsets: { start: number; end: number }) => bridge.pasteText(block, text, offsets),
    onPasteImage: bridge.pasteImage ? (file: File) => bridge.pasteImage!(block.id, file) : undefined,
    onLinkShortcut: bridge.openLinkDialog,
    onSlash: (blockId: string, trigger: SlashTrigger | null) => bridge.slash(blockId, trigger),
    onSpecialClick: (special: InlineSpecial) => {
      if (special.kind === "equation") {
        bridge.editInlineEquation(block.id, special.latex);
        return;
      }
      if (special.kind === "footnote") {
        bridge.editFootnote(block.id, special.footnote);
        return;
      }
      if (special.kind === "reminder") {
        if (special.withModifier) bridge.editReminder(block.id, special.reminder);
        else bridge.toggleReminder(block.id, special.reminder);
        return;
      }
      const mention: Mention = special.mention;
      if (mention.kind === "doc") bridge.openMentionDoc(mention.id, mention.title);
      else bridge.openMentionUser(mention.name);
    },
    onMention: (trigger: MentionTrigger | null) => bridge.mention(block.id, trigger),
    focusRequest: bridge.focusRequest,
    syncKey: bridge.syncKey,
  };
  const editable = (placeholder?: string, className?: string) => (
    <InlineEditor {...inlineProps} placeholder={placeholder} className={className} />
  );

  const renderBody = () => {
    switch (block.type) {
      case "heading": {
        const level = clampHeadingLevel(block.level);
        // Batch 15：标题左侧折叠按钮（会话级，不写库）；折叠后隐藏下方层级更深的块，
        // 按钮上的数字 = 被隐藏块数。按钮是原生 button，键盘 Enter / 空格即可展开。
        const foldLabel = folded ? `展开标题（隐藏 ${foldCount} 个块）` : foldCount ? `折叠标题（${foldCount} 个块）` : "折叠标题";
        return (
          <div className="doc-heading-row" data-heading-level={level}>
            <button
              type="button"
              className={`doc-heading-fold${folded ? " collapsed" : ""}${foldCount ? "" : " empty"}`}
              data-testid="doc-heading-fold"
              data-heading-level={level}
              data-collapsed={folded ? "1" : "0"}
              data-fold-count={foldCount}
              aria-expanded={!folded}
              aria-label={foldLabel}
              title={foldLabel}
              onClick={() => bridge.toggleHeadingFold(block.id)}
            >
              <span className="doc-heading-fold-caret" aria-hidden>
                {folded ? "▸" : "▾"}
              </span>
              {folded && foldCount ? (
                <span className="doc-heading-fold-count" data-testid="doc-heading-fold-count">
                  {foldCount}
                </span>
              ) : null}
            </button>
            <div className="doc-heading-text">{editable("标题", `doc-h doc-h${level}`)}</div>
          </div>
        );
      }
      case "bulleted_list":
        return (
          <div className="doc-list-row">
            <span className="doc-list-marker" aria-hidden>
              •
            </span>
            {editable("列表项")}
          </div>
        );
      case "numbered_list":
        return (
          <div className="doc-list-row">
            <span className="doc-list-marker doc-list-number" aria-hidden>
              {numberedIndex(blocks, index)}.
            </span>
            {editable("列表项")}
          </div>
        );
      case "todo":
        return (
          <div className={`doc-list-row doc-todo-row ${block.checked ? "checked" : ""}`}>
            <button
              type="button"
              className={`doc-checkbox ${block.checked ? "checked" : ""}`}
              role="checkbox"
              aria-checked={block.checked ? true : false}
              aria-label={block.checked ? "取消勾选" : "勾选待办"}
              onClick={() => bridge.changeBlock(block.id, { checked: !block.checked })}
            >
              {block.checked ? "✓" : ""}
            </button>
            {editable("待办事项")}
          </div>
        );
      case "quote":
        return <div className="doc-quote">{editable("引用")}</div>;
      case "quote_container": {
        // Batch 16：多段落引用容器。左侧竖线 + 背景；子块走 BlockList（回车 / Backspace /
        // 拖拽 / 复制全部沿用普通块交互），头部可折叠子块并显示样式标签。
        const containerStyle = quoteContainerStyleOf(block);
        const expanded = block.expanded !== false;
        return (
          <blockquote
            className={`doc-quote-container style-${containerStyle}${expanded ? "" : " collapsed"}`}
            data-testid="doc-quote-container"
            data-style={containerStyle}
            data-expanded={expanded ? "1" : "0"}
          >
            <div className="doc-quote-container-head">
              <button
                type="button"
                className={`doc-quote-container-caret ${expanded ? "expanded" : ""}`}
                data-testid="doc-quote-container-fold"
                aria-expanded={expanded}
                title={expanded ? "折叠引用容器子块" : "展开引用容器子块"}
                aria-label={expanded ? "折叠引用容器" : "展开引用容器"}
                onClick={() => bridge.changeBlock(block.id, { expanded: !expanded })}
              >
                ▶
              </button>
              <span className="doc-quote-container-label">{QUOTE_CONTAINER_STYLE_LABELS[containerStyle]}</span>
              <span className="doc-quote-container-count">{block.children?.length ?? 0} 段</span>
            </div>
            {expanded ? (
              <div className="doc-quote-container-body">
                <BlockList blocks={block.children ?? []} depth={depth + 1} bridge={bridge} parentId={block.id} />
                <button
                  type="button"
                  className="doc-add-child doc-quote-container-add"
                  data-testid="doc-quote-container-add"
                  onClick={() => bridge.appendChild(block.id)}
                >
                  + 添加段落
                </button>
              </div>
            ) : null}
          </blockquote>
        );
      }
      case "callout":
        return (
          <div className={`doc-callout ${CALLOUT_TONE[block.tone ?? "blue"] ?? "doc-callout-blue"}`}>
            <button
              type="button"
              className="doc-callout-emoji"
              data-testid="doc-callout-emoji"
              title="更换图标与高亮块配色（14 种飞书主题色）"
              aria-label="更换图标与高亮块配色"
              aria-expanded={calloutPickerOpen}
              onClick={() => setCalloutPickerOpen((open) => !open)}
            >
              {block.emoji ?? "💡"}
            </button>
            <div className="doc-callout-body">{editable("高亮块内容")}</div>
            {calloutPickerOpen ? (
              <>
                <div className="doc-callout-picker-backdrop" onClick={() => setCalloutPickerOpen(false)} />
                <div className="doc-callout-picker" data-testid="doc-callout-picker" role="dialog" aria-label="高亮块图标与配色">
                  <div className="doc-callout-picker-label">背景与边框配色</div>
                  <div className="doc-callout-tone-grid">
                    {CALLOUT_TONE_SWATCHES.map((item) => (
                      <button
                        key={item.tone}
                        type="button"
                        className={`doc-callout-tone-swatch ${(block.tone ?? "blue") === item.tone ? "active" : ""}`}
                        data-testid={`doc-callout-tone-${item.tone}`}
                        style={{ background: item.bg }}
                        title={item.label}
                        aria-label={item.label}
                        onClick={() => bridge.changeBlock(block.id, { tone: item.tone })}
                      />
                    ))}
                  </div>
                  <div className="doc-callout-picker-label">常用图标</div>
                  <div className="doc-callout-emoji-grid">
                    {CALLOUT_EMOJIS.map((em) => (
                      <button
                        key={em}
                        type="button"
                        className={`doc-callout-emoji-option ${(block.emoji ?? "💡") === em ? "active" : ""}`}
                        onClick={() => {
                          bridge.changeBlock(block.id, { emoji: em });
                          setCalloutPickerOpen(false);
                        }}
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            ) : null}
          </div>
        );
      case "code":
        return <CodeBlockView block={block} bridge={bridge} />;
      case "equation":
        return <EquationBlockView block={block} bridge={bridge} />;
      case "divider":
        return <hr className="doc-divider" />;
      case "file":
        return <FileBlockView block={block} bridge={bridge} />;
      case "embed":
        return <EmbedBlockView block={block} bridge={bridge} />;
      case "image":
        return <ImageBlockView block={block} bridge={bridge} />;
      case "table": {
        const rows = block.rows ?? [];
        const colCount = Math.max(1, ...rows.map((row) => row.length));
        const grid = tableMergeGrid(rows, block.merges);
        const selection: TableMergeRect | null = cellAnchor
          ? mergeRectOf(cellAnchor, cellFocus ?? cellAnchor)
          : null;
        const selectionLabel = selection ? formatMergeRange(selection) : "";
        const selectedMergeCount = selection
          ? (block.merges ?? []).filter((raw) => {
              const rect = parseMergeRange(raw);
              return Boolean(rect && rectIntersects(rect, selection));
            }).length
          : 0;
        // 列宽：优先使用拖拽预览，其次模型 colWidths，最后默认 120px。
        const widths = dragWidths ?? tableColWidths(rows, block.colWidths);
        const fixedWidths = Boolean(block.colWidths?.length || dragWidths);
        const applyRows = (nextRows: string[][]) => {
          const width = Math.max(1, ...nextRows.map((row) => row.length));
          bridge.changeBlock(block.id, {
            rows: nextRows,
            ...(block.merges?.length ? { merges: filterMergesForSize(block.merges, nextRows.length, width) ?? [] } : {}),
          });
          setCellAnchor(null);
          setCellFocus(null);
        };
        const updateCell = (rowIndex: number, colIndex: number, value: string) => {
          const next = rows.map((row) => [...row]);
          while (next.length <= rowIndex) next.push(Array.from({ length: colCount }, () => ""));
          while (next[rowIndex].length <= colIndex) next[rowIndex].push("");
          next[rowIndex][colIndex] = value;
          bridge.changeBlock(block.id, { rows: next });
        };
        const addRow = () => applyRows([...rows.map((row) => [...row]), Array.from({ length: colCount }, () => "")]);
        const removeRow = () => {
          if (rows.length <= 1) return;
          applyRows(rows.slice(0, -1).map((row) => [...row]));
        };
        const addCol = () => applyRows(rows.map((row) => [...row, ""]));
        const removeCol = () => {
          if (colCount <= 1) return;
          applyRows(rows.map((row) => row.slice(0, -1)));
        };
        const insertRowAt = (targetIndex: number) => {
          const next = rows.map((row) => [...row]);
          const clamped = Math.max(0, Math.min(next.length, targetIndex));
          next.splice(clamped, 0, Array.from({ length: colCount }, () => ""));
          applyRows(next);
        };
        const deleteRowAt = (targetIndex: number) => {
          if (rows.length <= 1) return;
          applyRows(rows.filter((_, idx) => idx !== targetIndex).map((row) => [...row]));
        };
        const insertColAt = (targetIndex: number) => {
          const clamped = Math.max(0, Math.min(colCount, targetIndex));
          applyRows(
            rows.map((row) => {
              const copy = [...row];
              copy.splice(clamped, 0, "");
              return copy;
            }),
          );
        };
        const deleteColAt = (targetIndex: number) => {
          if (colCount <= 1) return;
          applyRows(rows.map((row) => row.filter((_, idx) => idx !== targetIndex)));
        };
        const focusTableCell = (r: number, c: number) => {
          window.setTimeout(() => {
            const label = `${columnIndexToLabel(c + 1)}${r + 1}`;
            const field = tableWrapRef.current?.querySelector<HTMLElement>(`[data-cell="${label}"] textarea, [data-cell="${label}"] input`);
            if (field) {
              field.focus();
              setCellAnchor({ row: r, col: c });
              setCellFocus(null);
            }
          }, 0);
        };
        const selectCell = (position: CellPos, extend: boolean) => {
          if (extend) setCellFocus(position);
          else {
            setCellAnchor(position);
            setCellFocus(null);
          }
        };
        const applyMergeSelection = () => {
          if (!selection || !canMergeRect(selection)) return;
          const next = addTableCellMerge(block.merges, selection);
          if (next.length === (block.merges ?? []).length) {
            if (bridge.notify) bridge.notify("该区域与已有合并单元格重叠，请先拆分原合并", "error");
            return;
          }
          bridge.changeBlock(block.id, { merges: next });
          setCellAnchor(null);
          setCellFocus(null);
        };
        const splitMergeSelection = () => {
          if (!selection) return;
          bridge.changeBlock(block.id, { merges: removeTableCellMerges(block.merges, selection) });
          setCellAnchor(null);
          setCellFocus(null);
        };
        /** 给当前选区批量设置单元格样式（bg/color/align；空串表示清除该属性）。 */
        const applyCellStyle = (patch: { bg?: string; color?: string; align?: "left" | "center" | "right" }) => {
          if (!selection) return;
          const next = applyTableCellStyles(block.cellStyles, selection, patch);
          bridge.changeBlock(block.id, { cellStyles: next ?? {} });
        };
        // 列宽拖拽：pointerdown 记录起点，move 更新本地预览，up 写回模型。
        const beginResize = (colIndex: number) => (event: ReactPointerEvent<HTMLSpanElement>) => {
          event.preventDefault();
          event.stopPropagation();
          const current = dragWidths ?? tableColWidths(rows, block.colWidths);
          widthDragRef.current = { startX: event.clientX, widths: current, col: colIndex };
          setDragWidths(current);
          event.currentTarget.setPointerCapture?.(event.pointerId);
        };
        const moveResize = (event: ReactPointerEvent<HTMLSpanElement>) => {
          const drag = widthDragRef.current;
          if (!drag) return;
          const delta = event.clientX - drag.startX;
          const next = [...drag.widths];
          next[drag.col] = Math.max(TABLE_MIN_COL_WIDTH, Math.min(TABLE_MAX_COL_WIDTH, drag.widths[drag.col] + delta));
          setDragWidths(next);
        };
        const endResize = () => {
          const drag = widthDragRef.current;
          const current = dragWidths;
          widthDragRef.current = null;
          setDragWidths(null);
          if (drag && current) bridge.changeBlock(block.id, { colWidths: current.map((width) => Math.round(width)) });
        };
        const renderCells = (row: string[], rowIndex: number, headerRow: boolean): ReactNode[] => {
          const cells: ReactNode[] = [];
          for (let colIndex = 0; colIndex < row.length; colIndex += 1) {
            const info = grid[rowIndex]?.[colIndex];
            if (info?.covered) continue;
            const rowSpan = info?.rowSpan ?? 1;
            const colSpan = info?.colSpan ?? 1;
            const selected = Boolean(
              selection &&
                rowIndex + 1 >= selection.startRow &&
                rowIndex + 1 <= selection.endRow &&
                colIndex + 1 >= selection.startCol &&
                colIndex + 1 <= selection.endCol,
            );
            const merged = rowSpan > 1 || colSpan > 1;
            const isHeader = headerRow || (block.headerColumn === true && colIndex === 0);
            const style = tableCellStyle(block, rowIndex, colIndex);
            const cellStyle: CSSProperties | undefined = style
              ? {
                  ...(style.bg ? { background: style.bg } : {}),
                  ...(style.color ? { color: style.color } : {}),
                  ...(style.align ? { textAlign: style.align } : {}),
                }
              : undefined;
            const Tag = isHeader ? "th" : "td";
            const cellVal = row[colIndex] ?? "";
            const lineCount = Math.max(1, cellVal.split("\n").length);
            cells.push(
              <Tag
                key={colIndex}
                {...(rowSpan > 1 ? { rowSpan } : {})}
                {...(colSpan > 1 ? { colSpan } : {})}
                className={`${selected ? "selected" : ""} ${merged ? "merged" : ""}`.trim() || undefined}
                style={cellStyle}
                data-cell={`${columnIndexToLabel(colIndex + 1)}${rowIndex + 1}`}
                onClick={(event) => selectCell({ row: rowIndex, col: colIndex }, event.shiftKey)}
              >
                <textarea
                  className="doc-table-cell-input"
                  rows={lineCount}
                  value={cellVal}
                  aria-label={`单元格 ${rowIndex + 1}-${colIndex + 1}`}
                  style={cellStyle && style?.color ? { color: style.color, textAlign: style.align } : style?.align ? { textAlign: style.align } : undefined}
                  onFocus={() => {
                    if (!cellAnchor || cellAnchor.row !== rowIndex || cellAnchor.col !== colIndex) {
                      setCellAnchor({ row: rowIndex, col: colIndex });
                      setCellFocus(null);
                    }
                  }}
                  onChange={(event) => updateCell(rowIndex, colIndex, event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Tab") {
                      event.preventDefault();
                      event.stopPropagation();
                      const delta = event.shiftKey ? -1 : 1;
                      let nextC = colIndex + delta;
                      let nextR = rowIndex;
                      if (nextC >= colCount) {
                        nextC = 0;
                        nextR = rowIndex + 1;
                      } else if (nextC < 0) {
                        nextC = colCount - 1;
                        nextR = rowIndex - 1;
                      }
                      if (nextR >= rows.length && delta > 0) {
                        addRow();
                        focusTableCell(rows.length, 0);
                      } else if (nextR >= 0 && nextR < rows.length) {
                        focusTableCell(nextR, nextC);
                      }
                    } else if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
                      event.preventDefault();
                      if (rowIndex + 1 < rows.length) {
                        focusTableCell(rowIndex + 1, colIndex);
                      } else {
                        addRow();
                        focusTableCell(rows.length, colIndex);
                      }
                    }
                  }}
                />
              </Tag>,
            );
          }
          return cells;
        };
        const headerRowEnabled = block.header !== false;
        return (
          <div className="doc-table-wrap" data-testid="doc-table" ref={tableWrapRef}>
            <div className="doc-table-resizers" data-testid="doc-table-resize">
              {widths.map((width, index) => (
                <span key={index} className="doc-table-resizer-track" style={{ flex: `${width} 0 0` }}>
                  <span
                    className="doc-table-resizer"
                    data-col={index}
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`拖拽调整第 ${index + 1} 列宽度（当前 ${Math.round(width)}px）`}
                    title="拖拽调整列宽"
                    onPointerDown={beginResize(index)}
                    onPointerMove={moveResize}
                    onPointerUp={endResize}
                    onPointerCancel={endResize}
                  />
                </span>
              ))}
            </div>
            <div className="doc-table-grid-box">
              <table className="doc-table" style={fixedWidths ? { tableLayout: "fixed", width: "100%" } : undefined}>
                {fixedWidths ? (
                  <colgroup>
                    {widths.map((width, index) => (
                      <col key={index} style={{ width }} />
                    ))}
                  </colgroup>
                ) : null}
                {headerRowEnabled ? <thead><tr>{renderCells(rows[0] ?? [], 0, true)}</tr></thead> : null}
                <tbody>
                  {(headerRowEnabled ? rows.slice(1) : rows).map((row, offset) => {
                    const rowIndex = headerRowEnabled ? offset + 1 : offset;
                    return <tr key={rowIndex}>{renderCells(row, rowIndex, false)}</tr>;
                  })}
                </tbody>
              </table>
              {!bridge.readOnly ? (
                <button
                  type="button"
                  className="doc-table-edge-col"
                  title="在右侧新增一列"
                  aria-label="在右侧新增一列"
                  onClick={addCol}
                >
                  +
                </button>
              ) : null}
            </div>
            {!bridge.readOnly ? (
              <button
                type="button"
                className="doc-table-edge-row"
                title="在底部新增一行"
                aria-label="在底部新增一行"
                onClick={addRow}
              >
                + 添加一行
              </button>
            ) : null}
            <div className="doc-table-actions" data-testid="doc-table-toolbar">
              <button type="button" className="doc-mini-btn" onClick={addRow} title="增加一行">
                + 行
              </button>
              <button type="button" className="doc-mini-btn" onClick={removeRow} title="删除末尾行">
                − 行
              </button>
              <button type="button" className="doc-mini-btn" onClick={addCol} title="增加一列">
                + 列
              </button>
              <button type="button" className="doc-mini-btn" onClick={removeCol} title="删除末尾列">
                − 列
              </button>
              {cellAnchor ? (
                <>
                  <span className="doc-table-divider" aria-hidden />
                  <button
                    type="button"
                    className="doc-mini-btn"
                    title="在当前行上方插入一行"
                    onClick={() => insertRowAt(cellAnchor.row)}
                  >
                    ↑ 插行
                  </button>
                  <button
                    type="button"
                    className="doc-mini-btn"
                    title="在当前行下方插入一行"
                    onClick={() => insertRowAt(cellAnchor.row + 1)}
                  >
                    ↓ 插行
                  </button>
                  <button
                    type="button"
                    className="doc-mini-btn"
                    disabled={rows.length <= 1}
                    title="删除当前所在行"
                    onClick={() => deleteRowAt(cellAnchor.row)}
                  >
                    删行
                  </button>
                  <button
                    type="button"
                    className="doc-mini-btn"
                    title="在当前列左侧插入一列"
                    onClick={() => insertColAt(cellAnchor.col)}
                  >
                    ← 插列
                  </button>
                  <button
                    type="button"
                    className="doc-mini-btn"
                    title="在当前列右侧插入一列"
                    onClick={() => insertColAt(cellAnchor.col + 1)}
                  >
                    → 插列
                  </button>
                  <button
                    type="button"
                    className="doc-mini-btn"
                    disabled={colCount <= 1}
                    title="删除当前所在列"
                    onClick={() => deleteColAt(cellAnchor.col)}
                  >
                    删列
                  </button>
                </>
              ) : null}
              <button
                type="button"
                className={`doc-mini-btn ${headerRowEnabled ? "active" : ""}`}
                data-testid="doc-table-header-row"
                onClick={() => bridge.changeBlock(block.id, { header: !headerRowEnabled })}
                title="切换首行表头"
              >
                首行表头
              </button>
              <button
                type="button"
                className={`doc-mini-btn ${block.headerColumn ? "active" : ""}`}
                data-testid="doc-table-header-col"
                onClick={() => bridge.changeBlock(block.id, { headerColumn: block.headerColumn !== true })}
                title="切换首列表头"
              >
                首列表头
              </button>
              <span className="doc-table-divider" aria-hidden />
              <button
                type="button"
                className="doc-mini-btn"
                data-testid="doc-table-merge"
                disabled={!selection || !canMergeRect(selection)}
                onClick={applyMergeSelection}
                title="合并选中的矩形区域"
              >
                合并{selectionLabel ? ` ${selectionLabel}` : ""}
              </button>
              <button
                type="button"
                className="doc-mini-btn"
                data-testid="doc-table-split"
                disabled={!selection || selectedMergeCount === 0}
                onClick={splitMergeSelection}
                title="拆分选区内已合并的单元格"
              >
                拆分
              </button>
              <button
                type="button"
                className="doc-mini-btn"
                disabled={!block.merges?.length}
                onClick={() => {
                  bridge.changeBlock(block.id, { merges: [] });
                  setCellAnchor(null);
                  setCellFocus(null);
                }}
                title="拆分整个表格的所有合并单元格"
              >
                全部拆分
              </button>
              <span className="doc-table-hint">
                {selection
                  ? canMergeRect(selection)
                    ? `已选 ${selectionLabel}`
                    : "至少选择两个单元格才能合并"
                  : "点选单元格，Shift+点击框选；拖拽表头分隔线调整列宽"}
              </span>
            </div>
            {selection ? (
              <div className="doc-table-style-panel" data-testid="doc-table-style">
                <span className="doc-table-style-label">单元格底色</span>
                {TABLE_BG_COLORS.map((color, index) => (
                  <button
                    key={color}
                    type="button"
                    className="doc-color-swatch"
                    data-testid={`doc-table-bg-${index}`}
                    style={{ background: color }}
                    title={`底色 ${color}`}
                    aria-label={`设置单元格底色 ${color}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => applyCellStyle({ bg: color })}
                  />
                ))}
                <button type="button" className="doc-mini-btn" data-testid="doc-table-bg-clear" onClick={() => applyCellStyle({ bg: "" })}>
                  清除底色
                </button>
                <span className="doc-table-divider" aria-hidden />
                <span className="doc-table-style-label">文字颜色</span>
                {TABLE_TEXT_COLORS.map((color, index) => (
                  <button
                    key={color}
                    type="button"
                    className="doc-color-swatch"
                    data-testid={`doc-table-color-${index}`}
                    style={{ background: color }}
                    title={`文字颜色 ${color}`}
                    aria-label={`设置单元格文字颜色 ${color}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => applyCellStyle({ color })}
                  />
                ))}
                <span className="doc-table-divider" aria-hidden />
                <span className="doc-table-style-label">对齐</span>
                {(["left", "center", "right"] as const).map((align) => (
                  <button
                    key={align}
                    type="button"
                    className={`doc-mini-btn ${tableCellStyle(block, selection.startRow - 1, selection.startCol - 1)?.align === align ? "active" : ""}`}
                    data-testid={`doc-table-align-${align}`}
                    title={`单元格${align === "left" ? "左对齐" : align === "center" ? "居中" : "右对齐"}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => applyCellStyle({ align })}
                  >
                    {align === "left" ? "⇤" : align === "center" ? "↔" : "⇥"}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        );
      }
      case "toggle": {
        const expanded = block.expanded !== false;
        return (
          <div className="doc-toggle">
            <div className="doc-toggle-head">
              <button
                type="button"
                className={`doc-toggle-caret ${expanded ? "expanded" : ""}`}
                aria-expanded={expanded}
                title={expanded ? "折叠" : "展开"}
                aria-label={expanded ? "折叠" : "展开"}
                onClick={() => bridge.changeBlock(block.id, { expanded: !expanded })}
              >
                ▶
              </button>
              <div className="doc-toggle-summary">{editable("折叠块标题")}</div>
            </div>
            {expanded ? (
              <div className="doc-toggle-children">
                <BlockList blocks={block.children ?? []} depth={depth + 1} bridge={bridge} parentId={block.id} />
                <button type="button" className="doc-add-child" onClick={() => bridge.appendChild(block.id)}>
                  + 添加子块
                </button>
              </div>
            ) : null}
          </div>
        );
      }
      case "bookmark":
        return (
          <div className="doc-bookmark">
            <div className="doc-bookmark-icon" aria-hidden>
              🔖
            </div>
            <div className="doc-bookmark-body">
              <input
                className="doc-bookmark-title"
                value={block.title ?? ""}
                placeholder="书签标题"
                aria-label="书签标题"
                onChange={(event) => bridge.changeBlock(block.id, { title: event.target.value })}
              />
              <input
                className="doc-bookmark-url"
                value={block.url ?? ""}
                placeholder="https://"
                aria-label="书签地址"
                onChange={(event) => bridge.changeBlock(block.id, { url: event.target.value })}
              />
              <input
                className="doc-bookmark-desc"
                value={block.description ?? ""}
                placeholder="补充描述（可选）"
                aria-label="书签描述"
                onChange={(event) => bridge.changeBlock(block.id, { description: event.target.value })}
              />
            </div>
            <a className="doc-bookmark-open" href={block.url || undefined} target="_blank" rel="noopener noreferrer" title="打开链接" aria-label="打开链接">
              ↗
            </a>
          </div>
        );
      case "table_of_contents": {
        // Batch 10：按块上的目录设置过滤标题层级 / 隐藏标题，并渲染样式与序号预览。
        const config = tocConfigOf(block);
        const entries = filterTocEntries(bridge.tocEntries, config);
        const baseLevel = entries.length ? Math.min(...entries.map((entry) => entry.level)) : 1;
        const styleLabel = TOC_STYLE_LABELS[config.style];
        return (
          <div
            className="doc-toc"
            data-testid="doc-toc"
            data-style={config.style}
            data-levels={config.levels.join(",")}
            data-page-numbers={config.showPageNumbers ? "1" : "0"}
            data-hidden={config.hiddenHeadings.length || undefined}
          >
            <div
              className="doc-toc-head doc-toc-head-clickable"
              title="点击打开目录设置（层级 / 隐藏标题 / 页码 / 样式）"
              onClick={(event) => {
                // 齿轮按钮自己会打开弹层并 stopPropagation；点击标题区域同样进入设置。
                bridge.openTocSettings(block.id, event.currentTarget);
              }}
            >
              <span className="doc-toc-icon" aria-hidden>
                ≡
              </span>
              <span>本文目录</span>
              <span className="doc-toc-style-tag">{styleLabel}</span>
              {config.hiddenHeadings.length ? (
                <span className="doc-toc-hidden-tag" data-testid="doc-toc-hidden-tag">
                  隐藏 {config.hiddenHeadings.length}
                </span>
              ) : null}
              <button
                type="button"
                className="doc-mini-btn doc-toc-settings-toggle"
                data-testid="doc-toc-settings-toggle"
                title="目录设置（层级 / 隐藏标题 / 页码 / 样式）"
                aria-label="目录设置"
                onClick={(event) => {
                  event.stopPropagation();
                  bridge.openTocSettings(block.id, event.currentTarget);
                }}
              >
                ⚙
              </button>
            </div>
            {entries.length ? (
              <ol className={`doc-toc-list toc-style-${config.style}`}>
                {entries.map((entry, index) => {
                  const depth = Math.min(5, Math.max(0, entry.level - baseLevel));
                  // 样式 = 数字编号，或开启页码（前端预览用序号）时显示序号；项目符号样式显示 •
                  const marker =
                    config.style === "numbered" || config.showPageNumbers
                      ? `${index + 1}.`
                      : config.style === "bullet"
                        ? "•"
                        : "";
                  return (
                    <li
                      key={entry.blockId}
                      className={`doc-toc-item level-${depth + 1}`}
                      style={{ paddingLeft: 6 + depth * 16 }}
                    >
                      {marker ? (
                        <span className="doc-toc-marker" data-testid={config.showPageNumbers ? "doc-toc-number" : undefined} aria-hidden>
                          {marker}
                        </span>
                      ) : null}
                      <button
                        type="button"
                        className="doc-toc-link"
                        title={`跳转到「${entry.text || "（空标题）"}」`}
                        onClick={() => bridge.locateBlock(entry.blockId)}
                      >
                        {entry.text || "（空标题）"}
                      </button>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <div className="doc-toc-empty" data-testid="doc-toc-empty">
                {bridge.tocEntries.length
                  ? "当前目录设置下没有可显示的标题。点击齿轮调整显示的标题层级，或减少隐藏标题。"
                  : "还没有标题。添加 H1-H6 标题后，这里会自动生成目录，点击条目可跳转。"}
              </div>
            )}
          </div>
        );
      }
      case "subpage_list":
        return <SubpageListView block={block} bridge={bridge} />;
      case "columns": {
        const columns = block.columns ?? [];
        const ratios = block.widthRatios?.length === columns.length ? block.widthRatios : undefined;
        /** 调整栏数与比例：columns 与 widthRatios 在同一次模型变更里写回（避免短暂不一致）。 */
        const resizeColumns = (count: number, nextRatios?: number[]) => {
          bridge.changeColumns(
            block.id,
            (current) => {
              const target = Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, count));
              if (target === current.length) return current;
              if (target < current.length) return current.slice(0, target);
              return [...current, ...Array.from({ length: target - current.length }, () => [createBlock("paragraph")])];
            },
            nextRatios ? normalizeColumnRatios(nextRatios, Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, count))) ?? null : null,
          );
        };
        const setColumnCount = (count: number) => {
          // 保留已有比例：截断/补 1 后重新归一化。
          const current = ratios ? [...ratios] : Array.from({ length: columns.length }, () => 1);
          while (current.length < count) current.push(1);
          resizeColumns(count, current.slice(0, count));
        };
        const applyPreset = (presetRatios: number[]) => {
          resizeColumns(presetRatios.length, presetRatios);
        };
        const addColumn = () =>
          bridge.changeColumns(block.id, (current) =>
            current.length >= MAX_COLUMNS ? current : [...current, [createBlock("paragraph")]],
          );
        const removeColumn = () =>
          bridge.changeColumns(block.id, (current) =>
            current.length <= MIN_COLUMNS ? current : current.slice(0, -1),
          );
        const activePreset = (presetRatios: number[]): boolean => {
          if (columns.length !== presetRatios.length) return false;
          const normalized = normalizeColumnRatios(presetRatios, presetRatios.length);
          return Boolean(normalized && ratios && normalized.join(",") === ratios.join(","));
        };
        return (
          <div className="doc-columns" data-testid="doc-columns" data-columns={columns.length} data-ratios={ratios?.join(",") ?? ""}>
            <div
              className="doc-columns-grid"
              data-testid="doc-columns-ratios"
            >
              {columns.map((column, columnIndex) => (
                <div
                  key={columnIndex}
                  className="doc-column"
                  data-column-index={columnIndex}
                  data-ratio={ratios?.[columnIndex] ?? ""}
                  style={ratios ? { flexGrow: ratios[columnIndex], flexBasis: 0 } : undefined}
                  onClick={(event) => {
                    // 点击栏内空白区域：聚焦该栏第一个子块（contentEditable 复用现有块渲染）。
                    if ((event.target as HTMLElement).closest("[data-block-id]")) return;
                    const first = column[0];
                    if (first) bridge.focusBlock(first.id, "start");
                  }}
                >
                  <BlockList
                    blocks={column}
                    depth={depth + 1}
                    bridge={bridge}
                    parentId={`${block.id}:col${columnIndex}`}
                  />
                  {column.length === 0 ? (
                    <button
                      type="button"
                      className="doc-column-placeholder"
                      onClick={() => {
                        bridge.changeColumns(block.id, (current) => {
                          const next = current.map((entry) => entry);
                          next[columnIndex] = [createBlock("paragraph")];
                          return next;
                        });
                      }}
                    >
                      空白栏，点击添加内容
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
            {bridge.readOnly ? null : (
              <div className="doc-columns-actions">
                <span className="doc-columns-label">{columns.length} 栏</span>
                {[2, 3, 4, 5].map((count) => (
                  <button
                    key={count}
                    type="button"
                    className={`doc-mini-btn ${columns.length === count ? "active" : ""}`}
                    title={`切换为 ${count} 栏`}
                    aria-label={`切换为 ${count} 栏`}
                    onClick={() => setColumnCount(count)}
                  >
                    {count} 栏
                  </button>
                ))}
                <span className="doc-table-divider" aria-hidden />
                <span className="doc-columns-label">比例</span>
                {COLUMN_RATIO_PRESETS.map((preset, presetIndex) => (
                  <button
                    key={preset.label}
                    type="button"
                    className={`doc-mini-btn doc-columns-preset ${activePreset(preset.ratios) ? "active" : ""}`}
                    data-testid={`doc-columns-preset-${presetIndex}`}
                    title={`应用比例 ${preset.label}（${preset.ratios.length} 栏）`}
                    aria-label={`应用比例 ${preset.label}`}
                    onClick={() => applyPreset(preset.ratios)}
                  >
                    {preset.label}
                  </button>
                ))}
                <span className="doc-table-divider" aria-hidden />
                <button
                  type="button"
                  className="doc-mini-btn"
                  data-testid="doc-columns-add"
                  title="新增一栏"
                  disabled={columns.length >= MAX_COLUMNS}
                  onClick={addColumn}
                >
                  + 新增列
                </button>
                <button
                  type="button"
                  className="doc-mini-btn"
                  data-testid="doc-columns-remove"
                  title="删除最后一栏"
                  disabled={columns.length <= MIN_COLUMNS}
                  onClick={removeColumn}
                >
                  − 删除列
                </button>
              </div>
            )}
          </div>
        );
      }
      default:
        return editable("输入正文，或输入 / 插入内容");
    }
  };

  return (
    <div
      className={`doc-block doc-block-${block.type} ${bridge.activeBlockId === block.id ? "active" : ""} ${
        selected ? "selected" : ""
      } ${dropActive ? `drop-${bridge.dropTarget?.position ?? "after"}` : ""}`}
      data-testid="docs-block"
      data-block-id={block.id}
      data-block-type={block.type}
      data-selected={selected ? "true" : undefined}
      style={blockIndentStyle(block)}
      draggable={false}
      onDragOver={(event) => {
        if (!draggable || !bridge.draggingBlockId) return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        const position = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
        bridge.dragOverBlock(block.id, position);
      }}
      onDrop={(event) => {
        if (!draggable) return;
        event.preventDefault();
        bridge.drop();
      }}
    >
      <Gutter block={block} bridge={bridge} />
      <div className="doc-block-body">{renderBody()}</div>
    </div>
  );
}

export function BlockList({
  blocks,
  depth = 0,
  bridge,
  parentId,
}: {
  blocks: DocBlock[];
  depth?: number;
  bridge: BlockBridge;
  parentId?: string;
}) {
  if (!blocks.length && depth === 0) {
    return (
      <div className="doc-blocks-empty">
        <p>空文档，输入内容开始写作；输入 / 可以插入标题、列表、表格、代码块等。</p>
        <button
          type="button"
          className="office-btn ghost"
          onClick={() => bridge.openAddMenu("", document.body as unknown as HTMLElement)}
        >
          + 添加第一个块
        </button>
      </div>
    );
  }
  // Batch 15：折叠感知的可见行——被折叠标题隐藏的块不渲染；折叠标题本身显示计数。
  // 隐藏只发生在渲染层，content 模型不变，多选 / 复制 / 移动等操作仍覆盖折叠块。
  const rows = foldVisibleBlocks(blocks, bridge.foldedHeadingIds);
  return (
    <div className="doc-block-list" data-parent-id={parentId ?? "root"} data-depth={depth}>
      {rows.map((row) => (
        <BlockRow
          key={row.block.id}
          block={row.block}
          index={row.index}
          blocks={blocks}
          depth={depth}
          bridge={bridge}
          folded={row.folded}
          foldCount={row.foldCount}
        />
      ))}
    </div>
  );
}

// ------------------------------------------------------- read-only rendering

function tocStaticBlock(block: DocBlock, toc: DocTocEntry[]): ReactNode {
  // Batch 10：只读渲染（锁定 / 版本预览 / 长图）同样遵循目录设置。
  const config = tocConfigOf(block);
  const entries = filterTocEntries(toc, config);
  const baseLevel = entries.length ? Math.min(...entries.map((entry) => entry.level)) : 1;
  return (
    <div
      className="doc-toc"
      data-testid="doc-toc"
      data-style={config.style}
      data-levels={config.levels.join(",")}
      data-page-numbers={config.showPageNumbers ? "1" : "0"}
    >
      <div className="doc-toc-head">
        <span className="doc-toc-icon" aria-hidden>
          ≡
        </span>
        <span>本文目录</span>
        <span className="doc-toc-style-tag">{TOC_STYLE_LABELS[config.style]}</span>
      </div>
      {entries.length ? (
        <ol className={`doc-toc-list toc-style-${config.style}`}>
          {entries.map((entry, index) => {
            const depth = Math.min(5, Math.max(0, entry.level - baseLevel));
            const marker =
              config.style === "numbered" || config.showPageNumbers
                ? `${index + 1}.`
                : config.style === "bullet"
                  ? "•"
                  : "";
            return (
              <li
                key={entry.blockId}
                className={`doc-toc-item level-${depth + 1}`}
                style={{ paddingLeft: 6 + depth * 16 }}
              >
                {marker ? <span className="doc-toc-marker" aria-hidden>{marker}</span> : null}
                {entry.text || "（空标题）"}
              </li>
            );
          })}
        </ol>
      ) : (
        <div className="doc-toc-empty">
          {toc.length ? "当前目录设置下没有可显示的标题。" : "还没有标题，添加标题后自动生成目录。"}
        </div>
      )}
    </div>
  );
}

/** 只读正文里的图片区域评论标记（Batch 6）：锁定时仍可看标记并打开评论面板。 */
export interface StaticCommentBridge {
  pins: Map<string, ImageCommentPin[]>;
  flash: { blockId: string; rect: ImageCommentRect; nonce: number } | null;
  open: (blockId: string, commentId: string, rect: ImageCommentRect) => void;
}

function staticBlock(
  block: DocBlock,
  toc: DocTocEntry[],
  footnoteNumbers: FootnoteNumbering,
  commentBridge?: StaticCommentBridge,
): ReactNode {
  switch (block.type) {
    case "heading": {
      const level = clampHeadingLevel(block.level);
      return <div className={`doc-static-h doc-h${level}`} dangerouslySetInnerHTML={{ __html: spansToHtml(block.spans, footnoteNumbers) }} />;
    }
    case "bulleted_list":
      return (
        <div className="doc-list-row">
          <span className="doc-list-marker">•</span>
          <span dangerouslySetInnerHTML={{ __html: spansToHtml(block.spans, footnoteNumbers) }} />
        </div>
      );
    case "numbered_list":
      return (
        <div className="doc-list-row">
          <span className="doc-list-marker">·</span>
          <span dangerouslySetInnerHTML={{ __html: spansToHtml(block.spans, footnoteNumbers) }} />
        </div>
      );
    case "todo":
      return (
        <div className={`doc-list-row doc-todo-row ${block.checked ? "checked" : ""}`}>
          <span className="doc-checkbox">{block.checked ? "✓" : ""}</span>
          <span dangerouslySetInnerHTML={{ __html: spansToHtml(block.spans, footnoteNumbers) }} />
        </div>
      );
    case "quote":
      return <div className="doc-quote" dangerouslySetInnerHTML={{ __html: spansToHtml(block.spans, footnoteNumbers) }} />;
    case "quote_container": {
      // Batch 16：只读渲染（锁定 / 阅读态 / 版本预览 / 演示 / 长图）与编辑器共用容器样式；
      // 头部的折叠按钮 / 样式标签只在可编辑态出现，只读态直接渲染展开后的子块。
      const containerStyle = quoteContainerStyleOf(block);
      return (
        <blockquote
          className={`doc-quote-container doc-quote-container-static style-${containerStyle}`}
          data-testid="doc-quote-container"
          data-style={containerStyle}
        >
          <div className="doc-quote-container-body">
            {(block.children ?? []).map((child) => (
              <StaticBlock
                key={child.id}
                block={child}
                toc={toc}
                footnoteNumbers={footnoteNumbers}
                commentBridge={commentBridge}
              />
            ))}
          </div>
        </blockquote>
      );
    }
    case "callout":
      return (
        <div className={`doc-callout ${CALLOUT_TONE[block.tone ?? "blue"] ?? "doc-callout-blue"}`}>
          <span className="doc-callout-emoji">{block.emoji ?? "💡"}</span>
          <div className="doc-callout-body" dangerouslySetInnerHTML={{ __html: spansToHtml(block.spans, footnoteNumbers) }} />
        </div>
      );
    case "code": {
      if ((block.language ?? "").trim().toLowerCase() === "mermaid") {
        const rendered = renderMermaidSvg(block.text ?? "");
        return (
          <div
            className="doc-mermaid doc-mermaid-static"
            data-testid="doc-mermaid"
            data-diagram-kind={rendered.kind}
            dangerouslySetInnerHTML={{ __html: rendered.svg }}
          />
        );
      }
      return (
        <pre className="doc-static-code" data-language={normalizeCodeLanguage(block.language)}>
          <code dangerouslySetInnerHTML={{ __html: highlightToHtml(block.text ?? "", block.language) }} />
        </pre>
      );
    }
    case "equation":
      return (
        <div className="doc-equation doc-equation-static" data-testid="doc-equation-block" data-latex={block.latex ?? ""}>
          <div
            className="doc-equation-render"
            dangerouslySetInnerHTML={{ __html: renderEquationHtml(block.latex ?? "", true) }}
          />
        </div>
      );
    case "divider":
      return <hr className="doc-divider" />;
    case "file":
      return (
        <div className="doc-file doc-file-static" data-testid="doc-file">
          <span className="doc-file-icon" aria-hidden>
            {fileIconOf(block.name)}
          </span>
          {block.url ? (
            <a className="doc-file-name" href={block.url} target="_blank" rel="noopener noreferrer" download={block.name || undefined}>
              {block.name || "附件"}
            </a>
          ) : (
            <span className="doc-file-name">{block.name || "附件"}</span>
          )}
          <span className="doc-file-meta">{formatFileSize(block.size)}</span>
        </div>
      );
    case "embed": {
      const embedUrl = safeEmbedUrl(block.url);
      if (!embedUrl) return null;
      return (
        <div className="doc-embed doc-embed-static" data-testid="doc-embed">
          <div className="doc-embed-frame">
            <iframe
              className="doc-embed-iframe"
              src={embedUrl}
              title={block.title || "内嵌网页"}
              loading="lazy"
              referrerPolicy="no-referrer"
              sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"
              allowFullScreen
            />
          </div>
          {block.title ? <div className="doc-embed-caption">{block.title}</div> : null}
        </div>
      );
    }
    case "image": {
      if (!block.src) return null;
      const align = imageAlignOf(block.align);
      const width = clampImageWidth(block.width) ?? 100;
      const cropStyles = imageCropStyles(block);
      const pins = commentBridge?.pins.get(block.id) ?? [];
      const unresolvedPins = pins.filter((pin) => !pin.resolved).length;
      const flash = commentBridge?.flash && commentBridge.flash.blockId === block.id ? commentBridge.flash : null;
      return (
        <figure className={`doc-image doc-image-${align}`} data-testid="doc-image" data-align={align} data-width={width} style={{ textAlign: align }}>
          {/* 宽度百分比挂在 holder 上，图片/裁剪框内部用 100%，保证只读渲染与编辑器同宽。 */}
          <span className="doc-image-static-holder" style={{ width: `${width}%` }}>
            {cropStyles ? (
              <span className="doc-image-crop" style={{ ...cropStyles.frame, width: "100%", maxWidth: "100%" }}>
                <span className="doc-image-crop-inner" style={cropStyles.inner}>
                  <img src={block.src} alt={block.alt ?? ""} style={cropStyles.img} loading="lazy" />
                </span>
              </span>
            ) : (
              <img src={block.src} alt={block.alt ?? ""} style={{ width: "100%" }} loading="lazy" />
            )}
            {commentBridge ? (
              <span className="doc-image-comment-layer static" data-testid="doc-image-comment-layer">
                {pins.map((pin: ImageCommentPin) => (
                  <button
                    key={pin.commentId}
                    type="button"
                    className={`doc-image-comment-pin ${pin.resolved ? "resolved" : ""}`}
                    data-testid="doc-image-comment-pin"
                    data-comment-id={pin.commentId}
                    data-number={pin.number}
                    data-resolved={pin.resolved ? "1" : "0"}
                    style={anchorRectCenterStyle(pin.rect)}
                    title={`${anchorRegionLabel(pin.number)}${pin.resolved ? "（已解决）" : ""} · ${pin.author}：${pin.body.slice(0, 80)}`}
                    onClick={() => commentBridge.open(block.id, pin.commentId, pin.rect)}
                  >
                    {pin.resolved ? "✓" : pin.number}
                  </button>
                ))}
                {flash ? (
                  <span
                    key={flash.nonce}
                    className="doc-image-comment-flash"
                    data-testid="doc-image-comment-flash"
                    style={anchorRectToStyle(flash.rect)}
                  />
                ) : null}
                {unresolvedPins ? (
                  <span
                    className="doc-image-comment-count"
                    data-testid="doc-image-comment-count"
                    title={`${unresolvedPins} 条未解决的图片区域评论`}
                  >
                    💬 {unresolvedPins}
                  </span>
                ) : null}
              </span>
            ) : null}
          </span>
          {block.caption || block.alt ? <figcaption>{block.caption || block.alt}</figcaption> : null}
        </figure>
      );
    }
    case "table": {
      const rows = block.rows ?? [];
      const grid = tableMergeGrid(rows, block.merges);
      const headerRowEnabled = block.header !== false;
      const widths = block.colWidths?.length ? tableColWidths(rows, block.colWidths) : undefined;
      const renderStaticRow = (row: string[], rowIndex: number, headerRow: boolean): ReactNode => (
        <tr key={rowIndex}>
          {row.map((cell, colIndex) => {
            const info = grid[rowIndex]?.[colIndex];
            if (info?.covered) return null;
            const isHeader = headerRow || (block.headerColumn === true && colIndex === 0);
            const Tag = isHeader ? "th" : "td";
            const style = tableCellStyle(block, rowIndex, colIndex);
            return (
              <Tag
                key={colIndex}
                {...(info && info.rowSpan > 1 ? { rowSpan: info.rowSpan } : {})}
                {...(info && info.colSpan > 1 ? { colSpan: info.colSpan } : {})}
                style={
                  style
                    ? {
                        ...(style.bg ? { background: style.bg } : {}),
                        ...(style.color ? { color: style.color } : {}),
                        ...(style.align ? { textAlign: style.align } : {}),
                      }
                    : undefined
                }
              >
                {cell}
              </Tag>
            );
          })}
        </tr>
      );
      return (
        <table className="doc-table doc-table-static" style={widths ? { tableLayout: "fixed", width: "100%" } : undefined}>
          {widths ? (
            <colgroup>
              {widths.map((width, index) => (
                <col key={index} style={{ width }} />
              ))}
            </colgroup>
          ) : null}
          {headerRowEnabled && rows.length ? <thead>{renderStaticRow(rows[0], 0, true)}</thead> : null}
          <tbody>
            {(headerRowEnabled ? rows.slice(1) : rows).map((row, offset) =>
              renderStaticRow(row, headerRowEnabled ? offset + 1 : offset, false),
            )}
          </tbody>
        </table>
      );
    }
    case "toggle":
      return (
        <div className="doc-toggle">
          <div className="doc-toggle-head">
            <span className={`doc-toggle-caret ${block.expanded !== false ? "expanded" : ""}`}>▶</span>
            <div className="doc-toggle-summary" dangerouslySetInnerHTML={{ __html: spansToHtml(block.spans, footnoteNumbers) }} />
          </div>
          {block.expanded !== false ? (
            <div className="doc-toggle-children">
              {(block.children ?? []).map((child) => (
                <StaticBlock key={child.id} block={child} toc={toc} footnoteNumbers={footnoteNumbers} commentBridge={commentBridge} />
              ))}
            </div>
          ) : null}
        </div>
      );
    case "bookmark":
      return (
        <div className="doc-bookmark">
          <div className="doc-bookmark-icon">🔖</div>
          <div className="doc-bookmark-body">
            <div className="doc-bookmark-title">{block.title || block.url}</div>
            <div className="doc-bookmark-url">{block.url}</div>
            {block.description ? <div className="doc-bookmark-desc">{block.description}</div> : null}
          </div>
        </div>
      );
    case "table_of_contents":
      return tocStaticBlock(block, toc);
    case "subpage_list":
      return (
        <div className="doc-static-subpages" data-testid="docs-subpage-list-static">
          🗂 子页面列表（运行时按页面树生成）
        </div>
      );
    case "columns": {
      const columns = block.columns ?? [];
      const ratios = block.widthRatios?.length === columns.length ? block.widthRatios : undefined;
      return (
        <div className="doc-columns doc-columns-static" data-testid="doc-columns" data-columns={columns.length} data-ratios={ratios?.join(",") ?? ""}>
          <div className="doc-columns-grid">
            {columns.map((column, columnIndex) => (
              <div
                key={columnIndex}
                className="doc-column"
                data-column-index={columnIndex}
                style={ratios ? { flexGrow: ratios[columnIndex], flexBasis: 0 } : undefined}
              >
                {column.map((child) => (
                  <StaticBlock key={child.id} block={child} toc={toc} footnoteNumbers={footnoteNumbers} commentBridge={commentBridge} />
                ))}
              </div>
            ))}
          </div>
        </div>
      );
    }
    default:
      return <div className="doc-static-p" dangerouslySetInnerHTML={{ __html: spansToHtml(block.spans, footnoteNumbers) }} />;
  }
}

function StaticBlock({
  block,
  toc,
  footnoteNumbers,
  commentBridge,
}: {
  block: DocBlock;
  toc: DocTocEntry[];
  footnoteNumbers: FootnoteNumbering;
  commentBridge?: StaticCommentBridge;
}) {
  return (
    <div
      className={`doc-static-block doc-block-${block.type}`}
      data-block-id={block.id}
      style={blockIndentStyle(block)}
    >
      {staticBlock(block, toc, footnoteNumbers, commentBridge)}
    </div>
  );
}

/**
 * 只读正文渲染（版本预览 / 打印 / 锁定时 / Batch 12 演示模式用）。目录块与脚注编号
 * 从传入的块树实时生成；Batch 6 起可传 `commentBridge` 在图片上渲染区域评论标记
 * （锁定时也能打开评论面板）；Batch 12 起可传全文档 `tocEntries`（演示模式分页后
 * 目录块仍按整篇文档标题生成，而不是只看当前页）。
 */
export function StaticBlocks({
  blocks,
  commentBridge,
  tocEntries,
}: {
  blocks: DocBlock[];
  commentBridge?: StaticCommentBridge;
  /** 全文档目录条目（缺省按传入 blocks 动态生成）。 */
  tocEntries?: DocTocEntry[];
}) {
  const toc = tocEntries ?? buildTocEntries({ schema: 1, blocks });
  const footnoteNumbers = footnoteNumbering({ schema: 1, blocks });
  return (
    <div className="doc-static">
      {blocks.length ? (
        blocks.map((block) => (
          <StaticBlock key={block.id} block={block} toc={toc} footnoteNumbers={footnoteNumbers} commentBridge={commentBridge} />
        ))
      ) : (
        <p className="doc-static-empty">（空文档）</p>
      )}
    </div>
  );
}

export { BLOCK_TYPE_LABEL, createBlock, textOfSpans };
