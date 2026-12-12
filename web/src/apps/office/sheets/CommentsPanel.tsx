/**
 * 在线表格 — 单元格/区域评论线程面板与新建评论弹层（Batch 6）。
 *
 * 与 Editor 的分工：本文件只负责展示与交互，评论的 HTTP 读写、revision 校验、
 * 自动保存刷新全部留在 Editor（复用它统一的 runRevisionWrite 路径）。纯逻辑
 * （按 ref 分组、指示器位置、时间排序）在 utils.ts，便于单测。
 *
 * Batch 13：评论/回复支持图片附件（≤4 张、单张 ≤5MB、png/jpeg/webp/gif）——
 * 「图片」按钮多选上传（复用 `POST /api/office/uploads`）→ 缩略图预览/删除；
 * 评论列表显示缩略图，点击打开大图预览层（Esc / 点遮罩 / 关闭按钮）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { uploadSheetImage } from "./api";
import type { OfficeNotify } from "../types";
import type { SheetCommentAttachment, SheetCommentThread } from "./types";
import {
  commentAttachmentName,
  commentAttachmentSizeLabel,
  commentRangeLabel,
  formatVersionTime,
  groupCommentThreads,
  mergeCommentAttachments,
  validateCommentAttachmentFile,
} from "./utils";

// ------------------------------------- comment image attachments（Batch 13）

/** 文件 → 图片 data URL（上传端点需要 data URL；失败返回空串）。 */
function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => resolve("");
    reader.readAsDataURL(file);
  });
}

/** 上传返回的 MIME 归属到附件类型（上传端点会校验真实图片内容）。 */
function attachmentMime(kind: string | undefined, mime: string): SheetCommentAttachment["mime"] {
  if (kind === "png" || mime === "image/png") return "image/png";
  if (kind === "jpeg" || mime === "image/jpeg") return "image/jpeg";
  if (kind === "webp" || mime === "image/webp") return "image/webp";
  return "image/gif";
}

/**
 * 评论/回复输入区的图片选择器：多选本地图片 → 本地校验（数量/类型/大小）→
 * 上传到 `/api/office/uploads` → 缩略图预览 + 删除；上传失败/超限给中文提示。
 */
function CommentAttachmentPicker({
  attachments,
  onChange,
  notify,
  disabled = false,
}: {
  attachments: SheetCommentAttachment[];
  onChange: (next: SheetCommentAttachment[]) => void;
  notify: OfficeNotify;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);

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
          const dataUrl = await readFileAsDataUrl(file);
          if (!dataUrl) {
            notify(`读取「${file.name || "图片"}」失败，请重新选择`, "error");
            break;
          }
          try {
            const uploaded = await uploadSheetImage(file.name || "comment-image", dataUrl);
            next = mergeCommentAttachments(next, [
              {
                url: uploaded.url,
                mime: attachmentMime(uploaded.kind, uploaded.mime),
                size: uploaded.size,
                name: file.name || uploaded.name,
              },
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
    <div className="sh-comment-attachments" data-testid="sheet-comment-attach-strip">
      {attachments.map((attachment, index) => (
        <div className="sh-comment-attach-item" data-testid="sheet-comment-attach-preview" key={attachment.url}>
          <img
            src={attachment.url}
            alt={commentAttachmentName(attachment)}
            title={`${commentAttachmentName(attachment)} · ${commentAttachmentSizeLabel(attachment.size)}`}
          />
          <button
            type="button"
            className="sh-comment-attach-remove"
            data-testid="sheet-comment-attach-remove"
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
        className="sh-comment-attach-btn"
        data-testid="sheet-comment-attach"
        disabled={disabled || uploading}
        title="添加图片（≤4 张，单张 ≤5MB，支持 png/jpeg/webp/gif）"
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
        data-testid="sheet-comment-attach-input"
        onChange={(event) => {
          const input = event.currentTarget;
          void handleFiles(input.files).finally(() => {
            input.value = "";
          });
        }}
      />
      {uploading ? (
        <span className="sh-comment-attach-status" data-testid="sheet-comment-attach-status" role="status">
          正在上传图片…
        </span>
      ) : null}
    </div>
  );
}

/** 评论列表里的附件缩略图：点击打开大图预览层。 */
function CommentAttachmentsView({
  attachments,
  onOpen,
}: {
  attachments?: SheetCommentAttachment[];
  onOpen: (attachment: SheetCommentAttachment) => void;
}) {
  if (!attachments?.length) return null;
  return (
    <div className="sh-comment-attachments-view">
      {attachments.map((attachment) => (
        <button
          key={attachment.url}
          type="button"
          className="sh-comment-attachment"
          data-testid="sheet-comment-attachment"
          title={`${commentAttachmentName(attachment)} · ${commentAttachmentSizeLabel(attachment.size)}（点击查看大图）`}
          onClick={() => onOpen(attachment)}
        >
          <img src={attachment.url} alt={commentAttachmentName(attachment)} loading="lazy" />
        </button>
      ))}
    </div>
  );
}

/** 大图预览层：Esc / 点击遮罩 / 右上角关闭。 */
function CommentImageViewer({
  attachment,
  onClose,
}: {
  attachment: SheetCommentAttachment;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      className="sh-comment-image-viewer"
      data-testid="sheet-comment-image-viewer"
      role="dialog"
      aria-modal="true"
      aria-label="评论图片预览"
      onClick={onClose}
    >
      <figure className="sh-comment-image-viewer-inner" onClick={(event) => event.stopPropagation()}>
        <img src={attachment.url} alt={commentAttachmentName(attachment)} />
        <figcaption>
          {commentAttachmentName(attachment)} · {commentAttachmentSizeLabel(attachment.size)}
        </figcaption>
      </figure>
      <button
        type="button"
        className="sh-comment-image-viewer-close"
        data-testid="sheet-comment-image-viewer-close"
        aria-label="关闭图片预览"
        title="关闭（Esc）"
        onClick={(event) => {
          event.stopPropagation();
          onClose();
        }}
      >
        ✕
      </button>
    </div>
  );
}

// ------------------------------------------------------------ comments panel

export interface CommentsPanelProps {
  threads: SheetCommentThread[];
  /** 每个工作簿评论上限（含回复）。 */
  max: number;
  tabName: string;
  unresolved: number;
  notify: OfficeNotify;
  onClose: () => void;
  /** 点击线程：定位到对应单元格/区域并高亮闪烁。 */
  onLocate: (thread: SheetCommentThread) => void;
  /** 回复根评论（可带图片附件）；返回 false 表示失败（保留输入内容）。 */
  onReply: (parentId: string, body: string, attachments?: SheetCommentAttachment[]) => Promise<boolean>;
  onResolve: (commentId: string, resolved: boolean) => void;
  onDelete: (commentId: string) => void;
  onRefresh: () => void;
}

export function CommentsPanel(props: CommentsPanelProps) {
  const groups = useMemo(() => groupCommentThreads(props.threads), [props.threads]);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyAttachments, setReplyAttachments] = useState<Record<string, SheetCommentAttachment[]>>({});
  const [replyBusy, setReplyBusy] = useState<string | null>(null);
  const [imageViewer, setImageViewer] = useState<SheetCommentAttachment | null>(null);

  const submitReply = async (threadId: string): Promise<void> => {
    const text = (replyDrafts[threadId] ?? "").trim();
    const attachments = replyAttachments[threadId] ?? [];
    if (!text) return;
    setReplyBusy(threadId);
    try {
      const ok = await props.onReply(threadId, text, attachments.length ? attachments : undefined);
      if (ok) {
        setReplyDrafts((current) => ({ ...current, [threadId]: "" }));
        setReplyAttachments((current) => ({ ...current, [threadId]: [] }));
      }
    } finally {
      setReplyBusy(null);
    }
  };

  return (
    <aside
      className="sh-comments-panel"
      data-testid="sheet-comments-panel"
      role="complementary"
      aria-label={`评论面板 · ${props.tabName}`}
    >
      <div className="sh-comments-head">
        <div>
          <strong>评论 · {props.tabName}</strong>
          <div className="sh-comments-meta" data-testid="sheet-comments-count">
            {props.threads.length} 个线程 · {props.unresolved} 个未解决 · 上限 {props.max} 条
          </div>
        </div>
        <div className="sh-comments-head-actions">
          <button
            type="button"
            className="office-btn ghost icon"
            title="刷新评论"
            aria-label="刷新评论"
            data-testid="sheet-comments-refresh"
            onClick={props.onRefresh}
          >
            ↻
          </button>
          <button
            type="button"
            className="office-btn ghost icon"
            title="关闭评论面板"
            aria-label="关闭评论面板"
            data-testid="sheet-comments-close"
            onClick={props.onClose}
          >
            ✕
          </button>
        </div>
      </div>
      <div className="sh-comments-body">
        {groups.length === 0 && (
          <div className="office-hint" data-testid="sheet-comments-empty">
            本工作表还没有评论。选中单元格/区域后点工具栏「💬 评论」或单元格右键「评论…」新建线程。
          </div>
        )}
        {groups.map((group) => (
          <section className="sh-comment-group" data-testid="sheet-comment-group" data-ref={group.ref} key={group.ref}>
            <div className="sh-comment-group-head">
              <button
                type="button"
                className="sh-comment-locate"
                data-testid="sheet-comment-locate"
                title={`定位到 ${group.ref}`}
                onClick={() => props.onLocate(group.threads[0])}
              >
                {commentRangeLabel(group.ref)}
              </button>
              {group.unresolved > 0 ? (
                <span className="sh-comment-unresolved">{group.unresolved} 个未解决</span>
              ) : (
                <span className="sh-comment-settled">已全部解决</span>
              )}
            </div>
            {group.threads.map((thread) => (
              <article
                key={thread.id}
                className={`sh-comment-thread ${thread.resolved ? "resolved" : ""}`}
                data-testid="sheet-comment-thread"
                data-comment-id={thread.id}
                data-resolved={thread.resolved ? "1" : "0"}
              >
                <div className="sh-comment-thread-head">
                  <span className="sh-comment-author">{thread.author || "我"}</span>
                  <time className="sh-comment-time" dateTime={thread.createdAt}>
                    {formatVersionTime(thread.createdAt)}
                  </time>
                </div>
                <p className="sh-comment-body">{thread.body}</p>
                <CommentAttachmentsView attachments={thread.attachments} onOpen={setImageViewer} />
                {thread.replies.length > 0 && (
                  <div className="sh-comment-replies" data-testid="sheet-comment-replies">
                    {thread.replies.map((reply) => (
                      <div className="sh-comment-reply" data-testid="sheet-comment-reply" key={reply.id}>
                        <span className="sh-comment-author">{reply.author || "我"}</span>
                        <span className="sh-comment-reply-body">{reply.body}</span>
                        <time className="sh-comment-time" dateTime={reply.createdAt}>
                          {formatVersionTime(reply.createdAt)}
                        </time>
                        <CommentAttachmentsView attachments={reply.attachments} onOpen={setImageViewer} />
                      </div>
                    ))}
                  </div>
                )}
                <div className="sh-comment-actions">
                  <button
                    type="button"
                    className="office-btn ghost"
                    data-testid="sheet-comment-goto"
                    title="定位到该评论所在单元格/区域"
                    onClick={() => props.onLocate(thread)}
                  >
                    定位
                  </button>
                  <button
                    type="button"
                    className="office-btn ghost"
                    data-testid="sheet-comment-resolve"
                    onClick={() => props.onResolve(thread.id, !thread.resolved)}
                  >
                    {thread.resolved ? "重新打开" : "解决"}
                  </button>
                  <button
                    type="button"
                    className="office-btn ghost danger"
                    data-testid="sheet-comment-delete"
                    onClick={() => props.onDelete(thread.id)}
                  >
                    删除
                  </button>
                </div>
                <div className="sh-comment-reply-box">
                  <div className="sh-comment-reply-row">
                    <input
                      className="office-input"
                      data-testid="sheet-comment-reply-input"
                      placeholder="回复该评论…（可附图片）"
                      value={replyDrafts[thread.id] ?? ""}
                      maxLength={4_000}
                      onChange={(event) =>
                        setReplyDrafts((current) => ({ ...current, [thread.id]: event.target.value }))
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.shiftKey) {
                          event.preventDefault();
                          void submitReply(thread.id);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="office-btn"
                      data-testid="sheet-comment-reply-submit"
                      disabled={replyBusy === thread.id}
                      onClick={() => void submitReply(thread.id)}
                    >
                      回复
                    </button>
                  </div>
                  <CommentAttachmentPicker
                    attachments={replyAttachments[thread.id] ?? []}
                    onChange={(next) =>
                      setReplyAttachments((current) => ({ ...current, [thread.id]: next }))
                    }
                    notify={props.notify}
                    disabled={replyBusy === thread.id}
                  />
                </div>
              </article>
            ))}
          </section>
        ))}
      </div>
      {imageViewer && <CommentImageViewer attachment={imageViewer} onClose={() => setImageViewer(null)} />}
    </aside>
  );
}

// ----------------------------------------------------------- new comment dialog

export interface CommentDialogProps {
  refLabel: string;
  body: string;
  busy: boolean;
  error?: string;
  notify: OfficeNotify;
  /** Batch 13：待提交的图片附件（提交成功后由 Editor 清空）。 */
  attachments: SheetCommentAttachment[];
  onAttachmentsChange: (next: SheetCommentAttachment[]) => void;
  onChange: (body: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}

/** 新建评论输入弹层（工具栏「评论」或右键「评论…」打开）。 */
export function CommentDialog(props: CommentDialogProps) {
  return (
    <div
      className="office-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="新建单元格评论"
      data-testid="sheet-comment-dialog"
      onClick={props.onClose}
    >
      <div className="office-modal sh-comment-modal" onClick={(event) => event.stopPropagation()}>
        <div className="office-modal-head">
          <strong>评论 · {props.refLabel || "当前选区"}</strong>
          <button
            type="button"
            className="office-btn ghost icon"
            aria-label="关闭评论对话框"
            data-testid="sheet-comment-cancel"
            onClick={props.onClose}
          >
            ✕
          </button>
        </div>
        <div className="office-modal-body">
          <label className="office-field">
            <span>评论内容（最多 4000 字，支持多行；可附图片）</span>
            <textarea
              className="office-input sh-comment-input"
              data-testid="sheet-comment-input"
              rows={5}
              maxLength={4_000}
              value={props.body}
              placeholder="写下对该单元格/区域的评论，例如「这列口径待确认」…"
              autoFocus
              onChange={(event) => props.onChange(event.target.value)}
            />
          </label>
          <CommentAttachmentPicker
            attachments={props.attachments}
            onChange={props.onAttachmentsChange}
            notify={props.notify}
            disabled={props.busy}
          />
          {props.error && (
            <p className="office-hint sh-comment-error" data-testid="sheet-comment-error">
              {props.error}
            </p>
          )}
          <p className="office-hint">
            评论锚定单元格引用（筛选/隐藏行列不会漂移），独立保存、不修改单元格内容，也不影响工作表保护；
            图片附件每张 ≤5MB、最多 4 张。
          </p>
        </div>
        <div className="office-modal-foot">
          <button type="button" className="office-btn" onClick={props.onClose}>
            取消
          </button>
          <button
            type="button"
            className="office-btn primary"
            data-testid="sheet-comment-submit"
            disabled={props.busy}
            onClick={props.onSubmit}
          >
            {props.busy ? "提交中…" : "发表评论"}
          </button>
        </div>
      </div>
    </div>
  );
}
