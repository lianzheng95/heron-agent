/**
 * 右侧面板：评论 与 版本历史。
 *
 * 两个面板都是文档编辑器的侧边栏（不是模态框），Esc 可关闭；评论可定位到
 * 对应块，版本支持预览与恢复（恢复前服务端会自动备份当前内容）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OfficeNotify } from "../types";
import { getCurrentUser } from "../../../api";
import {
  addComment,
  createVersion,
  deleteComment,
  getVersionContent,
  getVersionDiff,
  listComments,
  listDocs,
  listVersions,
  restoreVersion,
  updateComment,
  uploadImage,
} from "./api";
import { StaticBlocks } from "./blocks";
import {
  COMMENT_FORMAT_ACTIONS,
  MAX_COMMENT,
  MAX_COMMENT_ATTACHMENTS,
  MAX_COMMENT_RAW,
  anchorRectLabel,
  anchorRectToStyle,
  anchorRegionLabel,
  applyCommentFormat,
  blockPlainText,
  canEditComment,
  commentAttachmentName,
  commentAttachmentSizeLabel,
  commentBodyParts,
  commentRichTextStats,
  extractOutline,
  findCommentMentionTrigger,
  formatDateTime,
  imageCommentPinMap,
  insertCommentMention,
  mergeCommentAttachments,
  parseCommentRichText,
  relativeTime,
  validateCommentAttachmentFile,
  type CommentFormatAction,
} from "./model";
import { ConfirmDialog } from "./ui";
import type {
  CommentMention,
  DocComment,
  DocCommentAttachment,
  DocCommentRichSegment,
  DocContent,
  DocDiffBlock,
  DocDiffSide,
  DocTextDiffPart,
  DocsItem,
  DocVersionDiff,
  DocVersionMeta,
} from "./types";

interface PanelChromeProps {
  title: string;
  count?: number;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

function PanelChrome({ title, count, onClose, children, footer }: PanelChromeProps) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <aside className="doc-panel" aria-label={title}>
      <header className="doc-panel-head">
        <strong>
          {title}
          {count !== undefined ? <span className="doc-panel-count">{count}</span> : null}
        </strong>
        <button type="button" className="office-btn ghost icon" onClick={onClose} aria-label="关闭面板" title="关闭（Esc）">
          ✕
        </button>
      </header>
      <div className="doc-panel-body">{children}</div>
      {footer ? <footer className="doc-panel-foot">{footer}</footer> : null}
    </aside>
  );
}

function blockExcerpt(content: DocContent, blockId: string): string | undefined {
  const stack = [...content.blocks];
  while (stack.length) {
    const block = stack.shift()!;
    if (block.id === blockId) {
      const text = (block.spans ?? []).map((span) => span.text).join("") || block.text || block.alt || "";
      return text ? text.slice(0, 80) : undefined;
    }
    if (block.children?.length) stack.push(...block.children);
    if (block.columns?.length) {
      for (const column of block.columns) stack.push(...column);
    }
  }
  return undefined;
}

// ------------------------------------------- 评论 @提及（Batch 7）

/** `@` 菜单里最多展示的文档数（当前用户固定在第一项）。 */
const COMMENT_MENTION_DOC_LIMIT = 8;
/** 打开 `@` 菜单时一次性拉取的文档列表条数（复用现有 docs 列表 API）。 */
const COMMENT_MENTION_DOC_FETCH = 20;

interface CommentMentionMenuProps {
  query: string;
  docs: DocsItem[];
  loading: boolean;
  currentUser: string;
  onPick: (mention: CommentMention) => void;
  onClose: () => void;
}

/**
 * 评论输入框的 `@` 候选菜单（Batch 7）：当前本地用户 + 最近文档列表。
 * 容器 `data-testid="doc-comment-mention-menu"`；doc 与 user 胶囊的 renderer 在
 * `CommentBody` 里（分别 `doc-comment-mention-doc` / `doc-comment-mention-user`）。
 */
function CommentMentionMenu({ query, docs, loading, currentUser, onPick, onClose }: CommentMentionMenuProps) {
  const needle = query.trim().toLowerCase();
  const filtered = docs
    .filter((doc) => !needle || (doc.title || "未命名文档").toLowerCase().includes(needle))
    .slice(0, COMMENT_MENTION_DOC_LIMIT);
  return (
    <div
      className="doc-comment-mention-menu"
      data-testid="doc-comment-mention-menu"
      role="menu"
      aria-label="提及"
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="doc-comment-mention-menu-head">
        <span>提及（@）</span>
        <button type="button" className="doc-comment-mention-close" aria-label="关闭提及菜单" title="关闭（Esc）" onClick={onClose}>
          ✕
        </button>
      </div>
      <button
        type="button"
        className="doc-comment-mention-option"
        data-testid="doc-comment-mention-user-option"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onPick({ kind: "user", name: currentUser })}
      >
        <span className="doc-comment-mention-option-icon" aria-hidden>
          👤
        </span>
        <span className="doc-comment-mention-option-title">@{currentUser}（当前用户）</span>
      </button>
      {/* Batch 8：@所有人（无参数 token `@{all}`，渲染为「@所有人」胶囊）。 */}
      <button
        type="button"
        className="doc-comment-mention-option"
        data-testid="doc-comment-mention-all-option"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onPick({ kind: "all" })}
      >
        <span className="doc-comment-mention-option-icon" aria-hidden>
          📢
        </span>
        <span className="doc-comment-mention-option-title">@所有人</span>
      </button>
      <div className="doc-comment-mention-menu-sep" aria-hidden />
      <div className="doc-comment-mention-menu-label">文档</div>
      {loading ? (
        <div className="doc-comment-mention-empty">正在加载文档…</div>
      ) : filtered.length ? (
        filtered.map((doc) => (
          <button
            key={doc.id}
            type="button"
            className="doc-comment-mention-option"
            data-testid="doc-comment-mention-doc-option"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick({ kind: "doc", id: doc.id, title: doc.title || "未命名文档" })}
          >
            <span className="doc-comment-mention-option-icon" aria-hidden>
              {doc.icon || "📄"}
            </span>
            <span className="doc-comment-mention-option-title">{doc.title || "未命名文档"}</span>
          </button>
        ))
      ) : (
        <div className="doc-comment-mention-empty" data-testid="doc-comment-mention-doc-empty">
          {docs.length ? "没有匹配的文档" : "还没有其它文档"}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------- 评论图片附件（Batch 8）

/**
 * 评论图片附件选择器（Batch 8）：选择本地图片（多选，≤4 张，单张 ≤5MB，
 * png/jpeg/webp/gif）→ 复用 `POST /api/office/uploads` 上传 → 缩略图预览 + 删除。
 * 上传中 / 失败都有中文提示；缩略图按选择顺序排列（`mergeCommentAttachments`）。
 */
function CommentAttachmentPicker({
  attachments,
  onChange,
  notify,
  disabled = false,
}: {
  attachments: DocCommentAttachment[];
  onChange: (next: DocCommentAttachment[]) => void;
  notify: OfficeNotify;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const atLimit = attachments.length >= MAX_COMMENT_ATTACHMENTS;

  const handleFiles = useCallback(
    async (files: FileList | null) => {
      const list = files ? [...files] : [];
      if (!list.length || uploading) return;
      let next = attachments;
      setUploading(true);
      try {
        for (const file of list) {
          const check = validateCommentAttachmentFile(file, next.length);
          if (!check.ok) {
            notify(check.error, "error");
            break;
          }
          let dataUrl = "";
          try {
            dataUrl = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
              reader.onerror = () => reject(new Error("读取失败"));
              reader.readAsDataURL(file);
            });
          } catch {
            notify(`读取「${file.name || "图片"}」失败，请重新选择`, "error");
            break;
          }
          try {
            const uploaded = await uploadImage(file.name || "comment-image", dataUrl);
            const kind = uploaded.kind;
            const mime: DocCommentAttachment["mime"] =
              kind === "png" ? "image/png" : kind === "jpeg" ? "image/jpeg" : kind === "webp" ? "image/webp" : "image/gif";
            next = mergeCommentAttachments(next, [
              { url: uploaded.url, mime, size: uploaded.size, name: file.name || uploaded.name },
            ]);
            onChange(next);
          } catch (error) {
            notify(
              `上传「${file.name || "图片"}」失败：${error instanceof Error ? error.message : "请稍后重试"}`,
              "error",
            );
            break;
          }
        }
      } finally {
        setUploading(false);
      }
    },
    [attachments, notify, onChange, uploading],
  );

  return (
    <div className="doc-comment-attachments" data-testid="doc-comment-attach-strip">
      {attachments.map((attachment, index) => (
        <div className="doc-comment-attach-item" data-testid="doc-comment-attach-preview" key={attachment.url}>
          <img
            src={attachment.url}
            alt={commentAttachmentName(attachment)}
            title={`${commentAttachmentName(attachment)} · ${commentAttachmentSizeLabel(attachment.size)}`}
          />
          <button
            type="button"
            className="doc-comment-attach-remove"
            data-testid="doc-comment-attach-remove"
            aria-label={`移除 ${commentAttachmentName(attachment)}`}
            title={`移除 ${commentAttachmentName(attachment)}`}
            disabled={disabled || uploading}
            onClick={() => onChange(attachments.filter((_item, cursor) => cursor !== index))}
          >
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        className="doc-comment-attach-btn"
        data-testid="doc-comment-attach"
        disabled={disabled || uploading || atLimit}
        title={atLimit ? `每条评论最多 ${MAX_COMMENT_ATTACHMENTS} 张图片` : "添加图片（≤4 张，单张 ≤5MB）"}
        onClick={() => inputRef.current?.click()}
      >
        {uploading ? "上传中…" : "🖼 图片"}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        hidden
        data-testid="doc-comment-attach-input"
        onChange={(event) => {
          const input = event.currentTarget;
          void handleFiles(input.files).finally(() => {
            input.value = "";
          });
        }}
      />
      {uploading ? (
        <span className="doc-comment-attach-status" data-testid="doc-comment-attach-status" role="status">
          正在上传图片…
        </span>
      ) : null}
    </div>
  );
}

/**
 * 评论列表里的附件缩略图（Batch 8）：点击打开大图预览层
 * （`doc-comment-image-viewer`，Esc / 点击遮罩关闭）。
 */
function CommentAttachmentsView({
  attachments,
  onOpen,
}: {
  attachments?: DocCommentAttachment[];
  onOpen: (attachment: DocCommentAttachment) => void;
}) {
  if (!attachments?.length) return null;
  return (
    <div className="doc-comment-attachments-view">
      {attachments.map((attachment) => (
        <button
          key={attachment.url}
          type="button"
          className="doc-comment-attachment"
          data-testid="doc-comment-attachment"
          title={`${commentAttachmentName(attachment)} · ${commentAttachmentSizeLabel(attachment.size)}（点击查看大图）`}
          onClick={() => onOpen(attachment)}
        >
          <img src={attachment.url} alt={commentAttachmentName(attachment)} loading="lazy" />
        </button>
      ))}
    </div>
  );
}

interface CommentComposerProps {
  docId: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  notify: OfficeNotify;
  placeholder: string;
  ariaLabel: string;
  submitLabel: string;
  /** Batch 8：已上传的图片附件（缩略图选择器与提交共用）；编辑态不显示附件选择器。 */
  attachments?: DocCommentAttachment[];
  onAttachmentsChange?: (next: DocCommentAttachment[]) => void;
  sending?: boolean;
  rows?: number;
  autoFocus?: boolean;
  onCancel?: () => void;
  cancelLabel?: string;
  /** 编辑态：隐藏附件选择器（PATCH 不改附件）。 */
  showAttachments?: boolean;
  /** 编辑态 / 测试用 data-testid（输入框 / 提交按钮 / 取消按钮）。 */
  inputTestId?: string;
  submitTestId?: string;
  cancelTestId?: string;
}

/**
 * 评论 / 回复输入框（Batch 8 起共用，Batch 14 增加富文本格式条）：
 * - 格式工具条 B / I / S / 代码 / 链接 **作用于 textarea 选区**（纯前端插入 Markdown 标记，
 *   再点一次取消；空选区插入占位并选中占位文字）；
 * - 输入 `@` 打开提及菜单，选中后插入 `@{user:名字}` / `@{doc:id:标题}` / `@{all}` token；
 * - 「图片」按钮选择图片上传后显示缩略图（≤4 张、单张 ≤5MB；编辑态隐藏）；
 * - 底部显示纯文本字数 / 格式降级提示（`commentRichTextStats`）。
 */
function CommentComposer({
  docId,
  value,
  onChange,
  onSubmit,
  notify,
  placeholder,
  ariaLabel,
  submitLabel,
  attachments = [],
  onAttachmentsChange,
  sending = false,
  rows = 3,
  autoFocus = false,
  onCancel,
  cancelLabel = "取消",
  showAttachments = true,
  inputTestId,
  submitTestId,
  cancelTestId,
}: CommentComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [trigger, setTrigger] = useState<{ start: number; end: number; query: string } | null>(null);
  const [docs, setDocs] = useState<DocsItem[] | null>(null);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const currentUser = getCurrentUser() ?? "本地用户";
  const stats = useMemo(() => commentRichTextStats(value), [value]);

  const loadDocs = useCallback(async () => {
    if (loadingDocs) return;
    setLoadingDocs(true);
    try {
      const list = await listDocs({ limit: COMMENT_MENTION_DOC_FETCH });
      setDocs(list.filter((doc) => doc.id !== docId));
    } catch (error) {
      setDocs([]);
      notify(error instanceof Error ? error.message : "加载文档列表失败", "error");
    } finally {
      setLoadingDocs(false);
    }
  }, [docId, loadingDocs, notify]);

  /** 首次出现 `@` 触发菜单时懒加载文档列表（复用 docs 列表 API）。 */
  useEffect(() => {
    if (trigger && docs === null) void loadDocs();
  }, [trigger, docs, loadDocs]);

  const updateAttachments = onAttachmentsChange ?? (() => undefined);

  const pickMention = useCallback(
    (mention: CommentMention) => {
      if (!trigger) return;
      const inserted = insertCommentMention(value, trigger, mention);
      onChange(inserted.text);
      setTrigger(null);
      window.setTimeout(() => {
        const field = textareaRef.current;
        if (!field) return;
        field.focus();
        field.setSelectionRange(inserted.caret, inserted.caret);
      }, 0);
    },
    [onChange, trigger, value],
  );

  /** 格式工具条：读取当前选区 → 纯函数插入 / 取消标记 → 写回并恢复选区。 */
  const applyFormat = useCallback(
    (action: CommentFormatAction) => {
      const field = textareaRef.current;
      const start = field?.selectionStart ?? value.length;
      const end = field?.selectionEnd ?? value.length;
      const result = applyCommentFormat(value, start, end, action);
      onChange(result.text);
      setTrigger(null);
      window.setTimeout(() => {
        const next = textareaRef.current;
        if (!next) return;
        next.focus();
        next.setSelectionRange(result.selectionStart, result.selectionEnd);
      }, 0);
    },
    [onChange, value],
  );

  return (
    <div className="doc-comment-composer">
      <div className="doc-comment-format-bar" data-testid="doc-comment-format-bar" role="toolbar" aria-label="评论格式">
        {COMMENT_FORMAT_ACTIONS.map((format) => (
          <button
            key={format.action}
            type="button"
            className={`doc-comment-format-btn ${format.action === "link" ? "icon" : ""}`}
            data-testid={format.testId}
            title={`${format.title}（作用于选中文字，纯前端插入标记）`}
            aria-label={format.title}
            disabled={sending}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => applyFormat(format.action)}
          >
            {format.label}
          </button>
        ))}
      </div>
      <div className="doc-comment-composer-field">
        <textarea
          ref={textareaRef}
          className="office-input doc-textarea"
          rows={rows}
          maxLength={MAX_COMMENT_RAW}
          value={value}
          placeholder={placeholder}
          aria-label={ariaLabel}
          autoFocus={autoFocus}
          data-testid={inputTestId}
          onChange={(event) => {
            const next = event.target.value;
            onChange(next);
            setTrigger(findCommentMentionTrigger(next, event.target.selectionStart ?? next.length));
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && trigger) {
              event.preventDefault();
              // 只关提及菜单，不要冒泡到面板的 Esc 关闭监听。
              event.stopPropagation();
              setTrigger(null);
              return;
            }
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              onSubmit();
            }
          }}
          onBlur={() => {
            // 菜单项用 mousedown preventDefault 保持焦点，点菜单不会触发这里的关闭；
            // 真正离开输入框时收起菜单。
            window.setTimeout(() => setTrigger(null), 120);
          }}
        />
        {trigger ? (
          <CommentMentionMenu
            query={trigger.query}
            docs={docs ?? []}
            loading={loadingDocs || docs === null}
            currentUser={currentUser}
            onPick={pickMention}
            onClose={() => setTrigger(null)}
          />
        ) : null}
      </div>
      {showAttachments ? (
        <CommentAttachmentPicker attachments={attachments} onChange={updateAttachments} notify={notify} disabled={sending} />
      ) : null}
      <div className="doc-comment-composer-actions">
        <span className="doc-comment-stats" data-testid="doc-comment-stats" role="status">
          {stats.chars}/{MAX_COMMENT} 字
          {stats.links ? ` · 链接 ${stats.links}` : ""}
          {stats.mentions ? ` · 提及 ${stats.mentions}` : ""}
          {stats.invalid ? ` · ${stats.invalid} 处格式未生效` : ""}
        </span>
        {onCancel ? (
          <button type="button" className="office-btn ghost" data-testid={cancelTestId} onClick={onCancel}>
            {cancelLabel}
          </button>
        ) : null}
        <button
          type="button"
          className="office-btn primary"
          data-testid={submitTestId}
          disabled={!value.trim() || sending}
          onClick={onSubmit}
        >
          {sending ? "发送中…" : submitLabel}
        </button>
      </div>
    </div>
  );
}

/** 段内纯文本换行渲染：按 `\n` 插入 `<br />`（评论气泡保留段落换行）。 */
function renderCommentRichText(text: string, prefix: string): React.ReactNode {
  if (!text.includes("\n")) return text;
  return text.split("\n").map((line, index) => (
    <span key={`${prefix}-${index}`}>
      {index > 0 ? <br /> : null}
      {line}
    </span>
  ));
}

/** 单个提及胶囊（@用户 / @文档 / @所有人）：富文本片段与旧纯文本片段共用。 */
function renderCommentMention(
  mention: CommentMention,
  key: React.Key,
  onOpenDoc?: (docId: string, title?: string) => void,
  onUserClick?: (name: string) => void,
): React.ReactNode {
  if (mention.kind === "all") {
    return (
      <span
        key={key}
        className="doc-comment-mention doc-comment-mention-all"
        data-testid="doc-comment-mention-all"
        title="@所有人（仅展示，不触发通知）"
      >
        @所有人
      </span>
    );
  }
  if (mention.kind === "doc") {
    return (
      <button
        key={key}
        type="button"
        className="doc-comment-mention doc-comment-mention-doc"
        data-testid="doc-comment-mention-doc"
        data-doc-id={mention.id}
        title={`打开文档：${mention.title}`}
        onClick={() => onOpenDoc?.(mention.id, mention.title)}
      >
        @{mention.title}
      </button>
    );
  }
  return (
    <span
      key={key}
      className="doc-comment-mention doc-comment-mention-user"
      data-testid="doc-comment-mention-user"
      title={`用户：${mention.name}（仅展示）`}
      role="button"
      tabIndex={0}
      onClick={() => onUserClick?.(mention.name)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") onUserClick?.(mention.name);
      }}
    >
      @{mention.name}
    </span>
  );
}

interface CommentBodyProps {
  body: string;
  /** 服务端返回的富文本片段（Batch 14）；缺省时本地用同一套纯函数解析。 */
  segments?: DocCommentRichSegment[];
  /** @文档 胶囊点击：在办公套件内打开该文档（调用方负责先 flush 保存）。 */
  onOpenDoc?: (docId: string, title?: string) => void;
  /** @用户 胶囊点击（本地版没有用户主页，仅提示）。 */
  onUserClick?: (name: string) => void;
}

/**
 * 评论正文渲染（Batch 14）：按 `segments` 生成 React 节点——加粗 `<strong>` / 斜体 `<em>` /
 * 删除线 `<s>` / 行内代码 `<code>` / 链接 `<a target="_blank" rel="noopener noreferrer">` /
 * 提及胶囊 / 段落换行（`<br />`）。**不拼接 HTML 字符串**，XSS 安全。
 */
function CommentBody({ body, segments, onOpenDoc, onUserClick }: CommentBodyProps) {
  const richSegments = useMemo(
    () => (segments && segments.length ? segments : parseCommentRichText(body).segments),
    [body, segments],
  );
  // 兼容旧调用（空正文 / 空片段）：沿用 Batch 7 的「纯文本 + 提及胶囊」拆分。
  const legacyParts = useMemo(() => (richSegments.length ? [] : commentBodyParts(body)), [body, richSegments.length]);
  return (
    <p className="doc-comment-body" data-testid="doc-comment-body">
      {richSegments.map((segment, index) => {
        const key = `${segment.kind}-${index}`;
        if (segment.kind === "text") {
          return <span key={key}>{renderCommentRichText(segment.text, key)}</span>;
        }
        if (segment.kind === "bold") {
          return (
            <strong key={key} className="doc-comment-rich-bold" data-testid="doc-comment-rich-bold">
              {renderCommentRichText(segment.text, key)}
            </strong>
          );
        }
        if (segment.kind === "italic") {
          return (
            <em key={key} className="doc-comment-rich-italic" data-testid="doc-comment-rich-italic">
              {renderCommentRichText(segment.text, key)}
            </em>
          );
        }
        if (segment.kind === "strike") {
          return (
            <s key={key} className="doc-comment-rich-strike" data-testid="doc-comment-rich-strike">
              {renderCommentRichText(segment.text, key)}
            </s>
          );
        }
        if (segment.kind === "code") {
          return (
            <code key={key} className="doc-comment-rich-code" data-testid="doc-comment-rich-code">
              {segment.text}
            </code>
          );
        }
        if (segment.kind === "link") {
          return (
            <a
              key={key}
              className="doc-comment-rich-link"
              data-testid="doc-comment-rich-link"
              href={segment.url}
              target="_blank"
              rel="noopener noreferrer"
              title={segment.url}
            >
              {renderCommentRichText(segment.text, key)}
            </a>
          );
        }
        return segment.mention ? renderCommentMention(segment.mention, key, onOpenDoc, onUserClick) : null;
      })}
      {legacyParts.map((part, index) =>
        part.kind === "text" ? (
          <span key={`legacy-${index}`}>{part.text}</span>
        ) : (
          renderCommentMention(part.mention, `legacy-${index}`, onOpenDoc, onUserClick)
        ),
      )}
    </p>
  );
}

interface CommentsPanelProps {
  docId: string;
  content: DocContent;
  selectionBlockId: string | null;
  /** 划词评论带入的精确选中文本（优先于整块摘要作为评论引用）。 */
  selectionQuoteText?: string | null;
  notify: OfficeNotify;
  onClose: () => void;
  onCommentsChanged: (comments: DocComment[]) => void;
  onLocate: (blockId: string) => void;
  /** 点击图片标记 / 评论里的「图片区域」：定位到图片并闪烁矩形（Batch 6）。 */
  onLocateAnchor?: (comment: DocComment) => void;
  /** 需要短暂高亮的评论 id（点击图片编号标记后打开面板时定位）。 */
  highlightId?: string | null;
  /** 外部新增评论后递增：面板已打开时重新拉取列表（图片框选评论从编辑器创建）。 */
  refreshToken?: number;
  /** 评论写入会推进文档 revision；同步回编辑器，避免下一次自动保存用旧版本。 */
  onRevision?: (revision: number) => void;
  /** Batch 7：评论正文里的 @文档 胶囊点击 → 在套件内打开该文档（Editor 负责先 flush 保存）。 */
  onOpenDoc?: (docId: string, title?: string) => void;
}

/** 评论面板：根评论 + 回复串（缩进展示），根评论可解决，回复/根评论都可删除。 */
export function CommentsPanel({
  docId,
  content,
  selectionBlockId,
  selectionQuoteText,
  notify,
  onClose,
  onCommentsChanged,
  onLocate,
  onLocateAnchor,
  highlightId,
  refreshToken,
  onRevision,
  onOpenDoc,
}: CommentsPanelProps) {
  const [comments, setComments] = useState<DocComment[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [filter, setFilter] = useState<"all" | "open" | "resolved">("all");
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [sendingReply, setSendingReply] = useState(false);
  /** Batch 8：根评论 / 回复的图片附件草稿（提交后清空）。 */
  const [draftAttachments, setDraftAttachments] = useState<DocCommentAttachment[]>([]);
  const [replyAttachments, setReplyAttachments] = useState<DocCommentAttachment[]>([]);
  /** Batch 8：评论区大图预览（Esc / 点遮罩 / 关闭按钮关闭）。 */
  const [imageViewer, setImageViewer] = useState<DocCommentAttachment | null>(null);
  /** Batch 14：评论编辑态（仅作者 = 当前用户可编辑；预填已存储的 Markdown 原文）。 */
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  /** 新评论记录当前登录用户（旧数据缺省作者是「我」，`canEditComment` 都视为本人）。 */
  const currentUser = getCurrentUser();
  const authorName = currentUser ?? undefined;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listComments(docId);
      setComments(list);
      onCommentsChanged(list);
    } catch (error) {
      notify(error instanceof Error ? error.message : "加载评论失败", "error");
    } finally {
      setLoading(false);
    }
  }, [docId, notify, onCommentsChanged]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 编辑器里框选图片区域发表评论后面板可能已经打开：refreshToken 变化时重拉列表。 */
  const lastRefreshToken = useRef(refreshToken);
  useEffect(() => {
    if (refreshToken === undefined || lastRefreshToken.current === refreshToken) return;
    lastRefreshToken.current = refreshToken;
    void load();
  }, [refreshToken, load]);

  /** 图片区域评论标记（Batch 6）：commentId → {number, rect}，编号按线程顺序 1..n。 */
  const pinMap = useMemo(() => imageCommentPinMap(comments), [comments]);

  useEffect(() => {
    if (!highlightId) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-comment-id="${highlightId}"]`);
    node?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [highlightId, comments.length]);

  const anchorText = useMemo(
    () =>
      (selectionQuoteText && selectionQuoteText.trim()
        ? selectionQuoteText.trim().slice(0, 160)
        : selectionBlockId
          ? blockExcerpt(content, selectionBlockId)
          : undefined),
    [content, selectionBlockId, selectionQuoteText],
  );

  const visible = comments.filter((thread) =>
    filter === "all" ? true : filter === "resolved" ? thread.resolved : !thread.resolved,
  );
  const replyCount = comments.reduce((sum, thread) => sum + (thread.replies?.length ?? 0), 0);

  const submit = async () => {
    if (!draft.trim() || sending) return;
    setSending(true);
    try {
      const result = await addComment(docId, {
        body: draft.trim(),
        ...(selectionBlockId ? { blockId: selectionBlockId, anchorText } : {}),
        ...(draftAttachments.length ? { attachments: draftAttachments } : {}),
        ...(authorName ? { author: authorName } : {}),
      });
      if (typeof result.revision === "number") onRevision?.(result.revision);
      setDraft("");
      setDraftAttachments([]);
      await load();
      notify("已添加评论");
    } catch (error) {
      notify(error instanceof Error ? error.message : "添加评论失败", "error");
    } finally {
      setSending(false);
    }
  };

  /** 开始编辑评论 / 回复：编辑框预填当前存储的 Markdown 原文。 */
  const startEdit = (comment: DocComment) => {
    setEditingId(comment.id);
    setEditDraft(comment.body);
    setReplyTo(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft("");
  };

  /** 保存编辑（PATCH body；attachments 不变，富文本规则与服务端一致）。 */
  const submitEdit = async (comment: DocComment) => {
    if (!editDraft.trim() || savingEdit) return;
    setSavingEdit(true);
    try {
      const result = await updateComment(docId, comment.id, { body: editDraft.trim() });
      if (typeof result.revision === "number") onRevision?.(result.revision);
      setEditingId(null);
      setEditDraft("");
      await load();
      notify("已保存评论修改");
    } catch (error) {
      notify(error instanceof Error ? error.message : "保存评论失败", "error");
    } finally {
      setSavingEdit(false);
    }
  };

  const submitReply = async (threadId: string) => {
    if (!replyDraft.trim() || sendingReply) return;
    setSendingReply(true);
    try {
      const result = await addComment(docId, {
        body: replyDraft.trim(),
        parentId: threadId,
        ...(replyAttachments.length ? { attachments: replyAttachments } : {}),
        ...(authorName ? { author: authorName } : {}),
      });
      if (typeof result.revision === "number") onRevision?.(result.revision);
      setReplyDraft("");
      setReplyAttachments([]);
      setReplyTo(null);
      await load();
      notify("已回复评论");
    } catch (error) {
      notify(error instanceof Error ? error.message : "回复评论失败", "error");
    } finally {
      setSendingReply(false);
    }
  };

  const toggleResolved = async (thread: DocComment) => {
    try {
      const result = await updateComment(docId, thread.id, { resolved: !thread.resolved });
      if (typeof result.revision === "number") onRevision?.(result.revision);
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : "更新评论失败", "error");
    }
  };

  const remove = async (comment: DocComment) => {
    try {
      const result = await deleteComment(docId, comment.id);
      if (typeof result.revision === "number") onRevision?.(result.revision);
      if (replyTo === comment.id) setReplyTo(null);
      await load();
      notify(result.repliesDeleted > 0 ? `已删除评论及其 ${result.repliesDeleted} 条回复` : "已删除评论");
    } catch (error) {
      notify(error instanceof Error ? error.message : "删除评论失败", "error");
    }
  };

  /** @用户 胶囊点击（Batch 7）：本地版没有用户主页，只提示「仅展示、不触发通知」。 */
  const mentionUserHint = useCallback(
    (name: string) => notify(`@${name}（用户提及仅展示，不触发通知）`),
    [notify],
  );

  return (
    <PanelChrome
      title="评论"
      count={comments.length}
      onClose={() => (imageViewer ? setImageViewer(null) : onClose())}
      footer={
        <div className="doc-comment-form">
          {selectionBlockId ? (
            <div className="doc-comment-anchor">
              <span className="doc-comment-anchor-label">评论选中块</span>
              <span className="doc-comment-anchor-text">{anchorText || "（空块）"}</span>
              {anchorText ? <span /> : null}
            </div>
          ) : (
            <div className="doc-comment-anchor muted">未选中块，评论会关联到整篇文档</div>
          )}
          <CommentComposer
            docId={docId}
            value={draft}
            onChange={setDraft}
            onSubmit={() => void submit()}
            notify={notify}
            placeholder="写下评论…（支持 **粗体** / *斜体* / ~~删除线~~ / `代码` / [链接](https://…)；Ctrl/⌘ + Enter 发送；输入 @ 提及）"
            ariaLabel="评论内容"
            submitLabel="发表评论"
            attachments={draftAttachments}
            onAttachmentsChange={setDraftAttachments}
            sending={sending}
            rows={3}
          />
        </div>
      }
    >
      <div className="doc-panel-filter">
        {(
          [
            ["all", "全部"],
            ["open", "未解决"],
            ["resolved", "已解决"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={`office-chip ${filter === value ? "active" : ""}`}
            onClick={() => setFilter(value)}
          >
            {label}
          </button>
        ))}
        {replyCount > 0 ? <span className="doc-panel-filter-meta">{replyCount} 条回复</span> : null}
      </div>
      {loading ? (
        <div className="doc-panel-loading">加载评论…</div>
      ) : visible.length === 0 ? (
        <div className="doc-panel-empty">{comments.length ? "没有符合筛选条件的评论" : "还没有评论，选中一个块后写下第一条评论。"}</div>
      ) : (
        <div className="doc-comment-list" ref={listRef}>
          {visible.map((thread) => {
            const pin = pinMap.get(thread.id);
            return (
              <article
                key={thread.id}
                className={`doc-comment ${thread.resolved ? "resolved" : ""} ${highlightId === thread.id ? "highlighted" : ""}`}
                data-testid="doc-comment-item"
                data-comment-id={thread.id}
                data-has-anchor={thread.anchor ? "1" : "0"}
              >
                <header className="doc-comment-head">
                  <span className="doc-comment-avatar" aria-hidden>
                    {(thread.author || "我").slice(0, 1)}
                  </span>
                  <span className="doc-comment-author">{thread.author}</span>
                  <time title={formatDateTime(thread.createdAt)}>{relativeTime(thread.createdAt)}</time>
                  {thread.resolved ? <span className="doc-comment-state">已解决</span> : null}
                </header>
                {thread.anchor && pin ? (
                  <button
                    type="button"
                    className={`doc-comment-anchor-tag ${thread.resolved ? "resolved" : ""}`}
                    data-testid="doc-comment-anchor-tag"
                    data-anchor-number={pin.number}
                    title={`${anchorRegionLabel(pin.number)} · ${anchorRectLabel(pin.rect)}（点击定位到图片并高亮区域）`}
                    onClick={() => onLocateAnchor?.(thread)}
                  >
                    <span className="doc-comment-anchor-thumb" aria-hidden>
                      <span className="doc-comment-anchor-thumb-rect" style={anchorRectToStyle(pin.rect)} />
                    </span>
                    <span className="doc-comment-anchor-label">{anchorRegionLabel(pin.number)}</span>
                    <span className="doc-comment-anchor-desc">{anchorRectLabel(pin.rect)}</span>
                  </button>
                ) : null}
                {editingId === thread.id ? (
                  <div className="doc-comment-edit-form" data-testid="doc-comment-edit-form">
                    <CommentComposer
                      docId={docId}
                      value={editDraft}
                      onChange={setEditDraft}
                      onSubmit={() => void submitEdit(thread)}
                      notify={notify}
                      placeholder="编辑评论…（支持 **粗体** / *斜体* / ~~删除线~~ / `代码` / [链接](https://…)，输入 @ 提及）"
                      ariaLabel="编辑评论内容"
                      submitLabel="保存修改"
                      attachments={thread.attachments ?? []}
                      sending={savingEdit}
                      rows={3}
                      showAttachments={false}
                      autoFocus
                      onCancel={cancelEdit}
                      inputTestId="doc-comment-edit-input"
                      submitTestId="doc-comment-edit-save"
                      cancelTestId="doc-comment-edit-cancel"
                    />
                  </div>
                ) : (
                  <CommentBody
                    body={thread.body}
                    segments={thread.segments}
                    onOpenDoc={onOpenDoc}
                    onUserClick={mentionUserHint}
                  />
                )}
                <CommentAttachmentsView attachments={thread.attachments} onOpen={setImageViewer} />
                {thread.anchorText ? <div className="doc-comment-quote">“{thread.anchorText}”</div> : null}

              {thread.replies?.length ? (
                <div className="doc-replies">
                  {thread.replies.map((reply) => (
                    <div key={reply.id} className="doc-reply">
                      <header className="doc-reply-head">
                        <span className="doc-comment-avatar small" aria-hidden>
                          {(reply.author || "我").slice(0, 1)}
                        </span>
                        <span className="doc-comment-author">{reply.author}</span>
                        <time title={formatDateTime(reply.createdAt)}>{relativeTime(reply.createdAt)}</time>
                        {canEditComment(reply, currentUser) ? (
                          <button
                            type="button"
                            className="doc-mini-btn doc-reply-edit"
                            data-testid="doc-comment-edit"
                            title="编辑自己的回复"
                            onClick={() => (editingId === reply.id ? cancelEdit() : startEdit(reply))}
                          >
                            {editingId === reply.id ? "取消编辑" : "编辑"}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="doc-mini-btn danger doc-reply-delete"
                          onClick={() => void remove(reply)}
                          title="删除该回复"
                        >
                          删除
                        </button>
                      </header>
                      {editingId === reply.id ? (
                        <div className="doc-comment-edit-form" data-testid="doc-comment-edit-form">
                          <CommentComposer
                            docId={docId}
                            value={editDraft}
                            onChange={setEditDraft}
                            onSubmit={() => void submitEdit(reply)}
                            notify={notify}
                            placeholder="编辑回复…（支持 Markdown 格式与 @ 提及）"
                            ariaLabel="编辑回复内容"
                            submitLabel="保存修改"
                            attachments={reply.attachments ?? []}
                            sending={savingEdit}
                            rows={2}
                            showAttachments={false}
                            autoFocus
                            onCancel={cancelEdit}
                            inputTestId="doc-comment-edit-input"
                            submitTestId="doc-comment-edit-save"
                            cancelTestId="doc-comment-edit-cancel"
                          />
                        </div>
                      ) : (
                        <CommentBody
                          body={reply.body}
                          segments={reply.segments}
                          onOpenDoc={onOpenDoc}
                          onUserClick={mentionUserHint}
                        />
                      )}
                      <CommentAttachmentsView attachments={reply.attachments} onOpen={setImageViewer} />
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="doc-comment-actions">
                {thread.anchor && pin && onLocateAnchor ? (
                  <button
                    type="button"
                    className="doc-mini-btn"
                    data-testid="doc-comment-anchor-locate"
                    onClick={() => onLocateAnchor(thread)}
                  >
                    定位图片区域
                  </button>
                ) : null}
                {thread.blockId ? (
                  <button type="button" className="doc-mini-btn" onClick={() => onLocate(thread.blockId!)}>
                    定位块
                  </button>
                ) : null}
                <button
                  type="button"
                  className="doc-mini-btn"
                  onClick={() => {
                    setReplyTo(replyTo === thread.id ? null : thread.id);
                    setReplyDraft("");
                    setReplyAttachments([]);
                  }}
                >
                  {replyTo === thread.id ? "取消回复" : "回复"}
                </button>
                <button type="button" className="doc-mini-btn" onClick={() => void toggleResolved(thread)}>
                  {thread.resolved ? "重新打开" : "标记已解决"}
                </button>
                {canEditComment(thread, currentUser) ? (
                  <button
                    type="button"
                    className="doc-mini-btn"
                    data-testid="doc-comment-edit"
                    title="编辑自己的评论（预填 Markdown 原文，保存走 PATCH 正文）"
                    onClick={() => (editingId === thread.id ? cancelEdit() : startEdit(thread))}
                  >
                    {editingId === thread.id ? "取消编辑" : "编辑"}
                  </button>
                ) : null}
                <button type="button" className="doc-mini-btn danger" onClick={() => void remove(thread)}>
                  删除
                </button>
              </div>

              {replyTo === thread.id ? (
                <div className="doc-reply-form">
                  <CommentComposer
                    docId={docId}
                    value={replyDraft}
                    onChange={setReplyDraft}
                    onSubmit={() => void submitReply(thread.id)}
                    notify={notify}
                    placeholder="回复这条评论…（支持 Markdown 格式与 @ 提及；Ctrl/⌘ + Enter 发送）"
                    ariaLabel="回复内容"
                    submitLabel="回复"
                    attachments={replyAttachments}
                    onAttachmentsChange={setReplyAttachments}
                    sending={sendingReply}
                    rows={2}
                    autoFocus
                    onCancel={() => setReplyTo(null)}
                  />
                </div>
              ) : null}
            </article>
            );
          })}
        </div>
      )}
      {imageViewer ? (
        <div
          className="doc-comment-image-viewer"
          data-testid="doc-comment-image-viewer"
          role="dialog"
          aria-modal="true"
          aria-label="图片预览"
          onClick={() => setImageViewer(null)}
        >
          <figure className="doc-comment-image-viewer-inner" onClick={(event) => event.stopPropagation()}>
            <img src={imageViewer.url} alt={commentAttachmentName(imageViewer)} />
            <figcaption>
              {commentAttachmentName(imageViewer)} · {commentAttachmentSizeLabel(imageViewer.size)}
            </figcaption>
          </figure>
          <button
            type="button"
            className="doc-comment-image-viewer-close"
            data-testid="doc-comment-image-viewer-close"
            aria-label="关闭图片预览"
            title="关闭（Esc）"
            onClick={(event) => {
              event.stopPropagation();
              setImageViewer(null);
            }}
          >
            ✕
          </button>
        </div>
      ) : null}
    </PanelChrome>
  );
}

interface OutlinePanelProps {
  content: DocContent;
  onLocate: (blockId: string) => void;
  onClose: () => void;
}

/**
 * 文档大纲面板：从 heading 块生成层级目录，点击滚动定位，滚动时高亮当前章节。
 * 无标题时显示空态提示；嵌套在折叠块内的标题会按 depth 缩进。
 */
export function OutlinePanel({ content, onLocate, onClose }: OutlinePanelProps) {
  const outline = useMemo(() => extractOutline(content), [content]);
  const [activeId, setActiveId] = useState<string | null>(outline[0]?.blockId ?? null);
  const [maxLevel, setMaxLevel] = useState<6 | 2 | 3>(6);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const filteredOutline = useMemo(() => {
    const levelFiltered = outline.filter((entry) => entry.level <= maxLevel);
    const visible: Array<(typeof outline)[number] & { hasChildren: boolean; collapsed: boolean }> = [];
    let skipUntilLevel: number | null = null;
    for (let i = 0; i < levelFiltered.length; i += 1) {
      const entry = levelFiltered[i];
      if (skipUntilLevel !== null) {
        if (entry.level > skipUntilLevel) continue;
        skipUntilLevel = null;
      }
      const next = levelFiltered[i + 1];
      const hasChildren = Boolean(next && next.level > entry.level);
      const collapsed = hasChildren && collapsedIds.has(entry.blockId);
      visible.push({ ...entry, hasChildren, collapsed });
      if (collapsed) skipUntilLevel = entry.level;
    }
    return visible;
  }, [collapsedIds, maxLevel, outline]);

  useEffect(() => {
    const container = document.querySelector<HTMLElement>(".doc-editor .doc-canvas");
    if (!container) {
      setActiveId(outline[0]?.blockId ?? null);
      return;
    }
    const update = () => {
      if (!outline.length) {
        setActiveId(null);
        return;
      }
      const containerTop = container.getBoundingClientRect().top;
      let current = outline[0].blockId;
      for (const entry of outline) {
        const element = container.querySelector<HTMLElement>(`[data-block-id="${entry.blockId}"]`);
        if (!element) continue;
        if (element.getBoundingClientRect().top - containerTop <= 96) current = entry.blockId;
        else break;
      }
      setActiveId(current);
    };
    update();
    container.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      container.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [outline, content]);

  const toggleCollapse = (blockId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(blockId)) next.delete(blockId);
      else next.add(blockId);
      return next;
    });
  };

  return (
    <PanelChrome title="大纲" count={outline.length} onClose={onClose}>
      <div className="doc-outline" data-testid="docs-outline">
        {outline.length > 0 ? (
          <div className="doc-panel-filter doc-outline-filter" data-testid="docs-outline-levels">
            {(
              [
                [6, "全部"],
                [2, "H1-H2"],
                [3, "H1-H3"],
              ] as const
            ).map(([lv, label]) => (
              <button
                key={lv}
                type="button"
                className={`office-chip ${maxLevel === lv ? "active" : ""}`}
                onClick={() => setMaxLevel(lv)}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}
        {outline.length === 0 ? (
          <div className="doc-panel-empty">
            还没有标题。把段落转换为标题（H1-H6）后，这里会自动生成大纲，方便长文档导航。
          </div>
        ) : (
          <ol className="doc-outline-list">
            {filteredOutline.map((entry) => (
              <li key={entry.blockId} className="doc-outline-row" style={{ paddingLeft: 6 + (entry.level - 1) * 14 }}>
                {entry.hasChildren ? (
                  <button
                    type="button"
                    className="doc-outline-caret"
                    aria-label={entry.collapsed ? "展开子章节" : "折叠子章节"}
                    onClick={() => toggleCollapse(entry.blockId)}
                  >
                    {entry.collapsed ? "▸" : "▾"}
                  </button>
                ) : (
                  <span className="doc-outline-caret-spacer" aria-hidden />
                )}
                <button
                  type="button"
                  className={`doc-outline-item level-${entry.level} ${activeId === entry.blockId ? "active" : ""}`}
                  title={entry.text || "（空标题）"}
                  onClick={() => {
                    setActiveId(entry.blockId);
                    onLocate(entry.blockId);
                  }}
                >
                  <span className="doc-outline-text">{entry.text || "（空标题）"}</span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>
    </PanelChrome>
  );
}

// ------------------------------------------------------- 版本对比（Batch 3）

/** 对比视图最多渲染的差异块数（其余只显示数量提示）。 */
const VISIBLE_DIFF_LIMIT = 200;

function diffSideLabel(side: DocDiffSide): string {
  if (side.kind === "current") return `当前正文（版本 ${side.revision ?? "?"}）`;
  return `版本「${side.label ?? side.title ?? side.id}」（${formatDateTime(side.createdAt)}）`;
}

/** 差异块的纯文本（没有 textDiff 时用于展示整块内容）。 */
function diffBlockText(block: DocDiffBlock["before"]): string {
  if (!block) return "";
  const text = blockPlainText(block).replace(/\s+/g, " ").trim();
  if (!text) return "（无文本内容）";
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}

/** 左右两栏中的一栏：只展示该侧存在的内容，删除红 / 新增绿 / 修改用行内 diff 高亮。 */
function DiffCell({
  block,
  side,
}: {
  block: DocDiffBlock;
  side: "before" | "after";
}) {
  if (side === "before" && block.kind === "added") return <div className="doc-diff-cell empty" aria-hidden />;
  if (side === "after" && block.kind === "removed") return <div className="doc-diff-cell empty" aria-hidden />;
  const tone =
    block.kind === "added" ? "added" : block.kind === "removed" ? "removed" : "modified";
  const parts: DocTextDiffPart[] | undefined = block.textDiff;
  const visibleParts = parts?.filter((part) => (side === "before" ? part.kind !== "added" : part.kind !== "removed"));
  return (
    <div className={`doc-diff-cell ${tone}`}>
      <div className="doc-diff-cell-head">
        <span className={`doc-diff-chip ${tone}`}>
          {tone === "added" ? "新增" : tone === "removed" ? "删除" : "修改"}
        </span>
        <span className="doc-diff-type">{block.type}</span>
        {block.kind === "modified" && block.fields?.length ? (
          <span className="doc-diff-fields">{block.fields.join(" / ")}</span>
        ) : null}
      </div>
      <div className="doc-diff-text">
        {visibleParts?.length ? (
          visibleParts.map((part, index) =>
            part.kind === "same" ? (
              <span key={index}>{part.text}</span>
            ) : (
              <mark key={index} className={part.kind === "removed" ? "doc-diff-del" : "doc-diff-ins"}>
                {part.text}
              </mark>
            ),
          )
        ) : (
          <span>{diffBlockText(side === "before" ? block.before : block.after)}</span>
        )}
      </div>
    </div>
  );
}

interface VersionsPanelProps {
  docId: string;
  notify: OfficeNotify;
  onClose: () => void;
  onRestored: () => void;
  /** 保存版本/恢复版本都会推进文档 revision；同步回编辑器。 */
  onRevision?: (revision: number) => void;
}

export function VersionsPanel({ docId, notify, onClose, onRestored, onRevision }: VersionsPanelProps) {
  const [versions, setVersions] = useState<DocVersionMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<{ version: DocVersionMeta; content: DocContent } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [confirm, setConfirm] = useState<DocVersionMeta | null>(null);
  const [savingManual, setSavingManual] = useState(false);
  /** 版本对比（Batch 3）：当前查看的差异 + 对比基准版本 + 对比目标（current 或版本 id）。 */
  const [diff, setDiff] = useState<DocVersionDiff | null>(null);
  const [diffVersion, setDiffVersion] = useState<DocVersionMeta | null>(null);
  const [against, setAgainst] = useState("current");
  const [diffLoading, setDiffLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setVersions(await listVersions(docId));
    } catch (error) {
      notify(error instanceof Error ? error.message : "加载版本失败", "error");
    } finally {
      setLoading(false);
    }
  }, [docId, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const openPreview = async (version: DocVersionMeta) => {
    try {
      const payload = await getVersionContent(docId, version.id);
      setPreview({ version: payload.version, content: payload.content });
      setDiff(null);
      setDiffVersion(null);
    } catch (error) {
      notify(error instanceof Error ? error.message : "读取版本失败", "error");
    }
  };

  const doRestore = async (version: DocVersionMeta) => {
    setRestoring(true);
    try {
      const result = await restoreVersion(docId, version.id);
      if (typeof result.revision === "number") onRevision?.(result.revision);
      setConfirm(null);
      setPreview(null);
      setDiff(null);
      setDiffVersion(null);
      notify(`已恢复到「${version.label ?? "版本"}」`);
      await load();
      onRestored();
    } catch (error) {
      notify(error instanceof Error ? error.message : "恢复版本失败", "error");
    } finally {
      setRestoring(false);
    }
  };

  const saveManual = async () => {
    setSavingManual(true);
    try {
      const result = await createVersion(docId, "手动保存");
      if (typeof result.revision === "number") onRevision?.(result.revision);
      await load();
      notify("已保存当前版本");
    } catch (error) {
      notify(error instanceof Error ? error.message : "保存版本失败", "error");
    } finally {
      setSavingManual(false);
    }
  };

  /** 打开版本对比：默认与当前正文对比，也可选任意另一版本（任意两版本对比）。 */
  const openDiff = async (version: DocVersionMeta, target = "current") => {
    setDiffVersion(version);
    setAgainst(target);
    setDiffLoading(true);
    try {
      const payload = await getVersionDiff(docId, version.id, target === "current" ? undefined : target);
      setDiff(payload);
      setPreview(null);
    } catch (error) {
      notify(error instanceof Error ? error.message : "加载版本对比失败", "error");
    } finally {
      setDiffLoading(false);
    }
  };

  const closeDiff = () => {
    setDiff(null);
    setDiffVersion(null);
    setAgainst("current");
  };

  /** 对比视图中只渲染有变化的块（相同块只计数），避免长文档把面板撑爆。 */
  const changedBlocks = useMemo(
    () => (diff ? diff.blocks.filter((block) => block.kind !== "same").slice(0, VISIBLE_DIFF_LIMIT) : []),
    [diff],
  );
  const changedTotal = diff ? diff.blocks.filter((block) => block.kind !== "same").length : 0;
  const sameCount = diff ? diff.blocks.length - changedTotal : 0;

  return (
    <PanelChrome
      title="版本历史"
      count={versions.length}
      onClose={onClose}
      footer={
        <button type="button" className="office-btn" onClick={() => void saveManual()} disabled={savingManual}>
          {savingManual ? "保存中…" : "保存当前版本"}
        </button>
      }
    >
      {diff || diffVersion ? (
        <div className="doc-version-diff" data-testid="docs-version-diff">
          <div className="doc-diff-head">
            <div className="doc-diff-head-main">
              <strong>版本对比</strong>
              {diff ? (
                <span className="doc-diff-side-label">
                  {diffSideLabel(diff.from)} → {diffSideLabel(diff.to)}
                </span>
              ) : null}
            </div>
            <select
              className="office-select doc-diff-against"
              data-testid="docs-diff-against"
              aria-label="对比目标"
              value={against}
              disabled={diffLoading || !diffVersion}
              onChange={(event) => {
                if (diffVersion) void openDiff(diffVersion, event.target.value);
              }}
            >
              <option value="current">当前正文</option>
              {diffVersion
                ? versions
                    .filter((version) => version.id !== diffVersion.id)
                    .map((version) => (
                      <option key={version.id} value={version.id}>
                        {version.label ?? "自动保存"} · {relativeTime(version.createdAt)}
                      </option>
                    ))
                : null}
            </select>
            <button
              type="button"
              className="office-btn ghost icon"
              data-testid="docs-diff-close"
              aria-label="关闭版本对比"
              title="关闭对比（Esc）"
              onClick={closeDiff}
            >
              ✕
            </button>
          </div>
          {diffLoading ? (
            <div className="doc-panel-loading">正在计算版本差异…</div>
          ) : diff ? (
            <>
              <div className="doc-diff-summary" data-testid="docs-diff-summary">
                <span className="doc-diff-stat added">新增 {diff.summary.added}</span>
                <span className="doc-diff-stat removed">删除 {diff.summary.removed}</span>
                <span className="doc-diff-stat modified">修改 {diff.summary.modified}</span>
                <span className="doc-diff-stat same">未变更 {sameCount}</span>
              </div>
              {changedTotal > 0 ? (
                <>
                  <div className="doc-diff-columns" aria-hidden>
                    <span className="doc-diff-col-head before">版本内容</span>
                    <span className="doc-diff-col-head after">当前 / 对比内容</span>
                  </div>
                  <div className="doc-diff-list">
                    {changedBlocks.map((block) => (
                      <div
                        key={`${block.path}-${block.blockId}`}
                        className={`doc-diff-row kind-${block.kind}`}
                        data-testid="docs-diff-block"
                        data-kind={block.kind}
                      >
                        <DiffCell block={block} side="before" />
                        <DiffCell block={block} side="after" />
                      </div>
                    ))}
                  </div>
                  {changedTotal > changedBlocks.length ? (
                    <div className="doc-diff-more">
                      …（共 {changedTotal} 处差异，已展示前 {changedBlocks.length} 处）
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="doc-panel-empty" data-testid="docs-diff-empty">
                  两个版本内容一致，没有需要展示的差异。
                </div>
              )}
              <div className="doc-diff-actions">
                <button
                  type="button"
                  className="office-btn primary"
                  data-testid="docs-version-diff-restore"
                  disabled={restoring || !diffVersion}
                  onClick={() => {
                    if (diffVersion) setConfirm(diffVersion);
                  }}
                >
                  恢复此版本
                </button>
              </div>
            </>
          ) : (
            <div className="doc-panel-empty">选择要对比的版本。</div>
          )}
        </div>
      ) : loading ? (
        <div className="doc-panel-loading">加载版本…</div>
      ) : versions.length === 0 ? (
        <div className="doc-panel-empty">
          还没有历史版本。文档修改后，若距上次版本超过 5 分钟会自动保存一版；也可以手动保存当前版本。
        </div>
      ) : (
        <ol className="doc-version-list">
          {versions.map((version) => (
            <li key={version.id} className="doc-version-row">
              <div className="doc-version-main">
                <span className="doc-version-label">{version.label ?? "自动保存"}</span>
                <span className="doc-version-meta" title={formatDateTime(version.createdAt)}>
                  {relativeTime(version.createdAt)} · {(version.size / 1024).toFixed(1)} KB
                </span>
              </div>
              <div className="doc-version-actions">
                <button type="button" className="doc-mini-btn" onClick={() => void openPreview(version)}>
                  预览
                </button>
                <button
                  type="button"
                  className="doc-mini-btn"
                  data-testid="docs-version-compare"
                  title="与当前正文或另一版本对比"
                  onClick={() => void openDiff(version)}
                >
                  对比
                </button>
                <button type="button" className="doc-mini-btn" onClick={() => setConfirm(version)}>
                  恢复
                </button>
              </div>
            </li>
          ))}
        </ol>
      )}
      {preview ? (
        <div className="doc-version-preview">
          <div className="doc-version-preview-head">
            <strong>{preview.version.label ?? "版本预览"}</strong>
            <button type="button" className="office-btn ghost icon" onClick={() => setPreview(null)} aria-label="关闭预览">
              ✕
            </button>
          </div>
          <div className="doc-version-preview-body">
            <StaticBlocks blocks={preview.content.blocks} />
          </div>
        </div>
      ) : null}
      {confirm ? (
        <ConfirmDialog
          title="恢复历史版本"
          message={
            <>
              将把文档恢复到「{confirm.label ?? "自动保存"}」（{formatDateTime(confirm.createdAt)}）。
              恢复前会自动把当前内容备份为一个新版本，可再次回滚。
            </>
          }
          confirmText={restoring ? "恢复中…" : "确认恢复"}
          onClose={() => setConfirm(null)}
          onConfirm={() => doRestore(confirm)}
        />
      ) : null}
    </PanelChrome>
  );
}
