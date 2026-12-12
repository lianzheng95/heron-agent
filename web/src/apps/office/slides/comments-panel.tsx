/**
 * 评论抽屉（Batch 6，对标飞书演示的幻灯片 / 元素评论）。
 *
 * - 顶部快捷发表：针对当前页 / 当前选中元素写评论；
 * - 按页分组的线程列表：作者、时间、正文、回复、解决 / 重新打开、删除；
 * - 点击线程跳转到对应页并选中元素（有元素评论时）；
 * - 面板不直接发请求：所有写操作通过 props 回调交给编辑器调用 API 并刷新列表。
 *
 * Batch 13：评论 / 回复支持图片附件——输入区「图片」按钮（多选上传，复用
 * `POST /api/office/uploads`）→ 缩略图预览 / 删除；列表里的附件缩略图点击打开
 * 大图预览层（Esc / 点击遮罩关闭）。上传中 / 失败都有中文提示。
 */
import { useEffect, useRef, useState } from "react";
import type { OfficeNotify } from "../types";
import { uploadSlideCommentImage } from "./api";
import {
  MAX_COMMENT_ATTACHMENTS,
  commentAttachmentName,
  commentAttachmentSizeLabel,
  commentBadgeText,
  commentCount,
  commentLocationLabel,
  commentThreadTitle,
  formatCommentTime,
  groupCommentsBySlide,
  mergeCommentAttachments,
  unresolvedRootCount,
  validateCommentAttachmentFile,
  type SlideCommentAttachment,
  type SlideCommentThread,
} from "./comments";
import type { DeckContent } from "./types";

export interface CommentCreateInput {
  slideId: string;
  elementId?: string;
  body: string;
  /** Batch 13：图片附件（≤4 张，本地上传 URL）。 */
  attachments?: SlideCommentAttachment[];
}

export interface CommentsPanelProps {
  deck: DeckContent;
  /** 已经过本地可见性过滤的线程（按页排序）。 */
  threads: SlideCommentThread[];
  loading: boolean;
  error?: string;
  activeSlideId: string;
  /** 当前唯一选中的元素（快捷发表评论的定位）。 */
  elementId?: string;
  onJump: (slideId: string, elementId?: string) => void;
  onCreate: (input: CommentCreateInput) => Promise<boolean>;
  onReply: (parentId: string, body: string, attachments?: SlideCommentAttachment[]) => Promise<boolean>;
  onResolve: (commentId: string, resolved: boolean) => Promise<boolean>;
  onDelete: (commentId: string) => Promise<boolean>;
  onRefresh: () => void;
  onClose: () => void;
  /** Batch 13：图片上传中 / 失败的中文提示。 */
  notify: OfficeNotify;
}

/**
 * 评论图片附件选择器（Batch 13）：多选本地图片（≤4 张，单张 ≤5MB，
 * png/jpeg/webp/gif）→ 复用 `POST /api/office/uploads` 上传 → 缩略图预览 + 删除。
 * 上传中 / 失败都有中文提示；缩略图按选择顺序排列（`mergeCommentAttachments`）。
 */
function CommentAttachmentPicker({
  attachments,
  onChange,
  notify,
  disabled = false,
}: {
  attachments: SlideCommentAttachment[];
  onChange: (next: SlideCommentAttachment[]) => void;
  notify: OfficeNotify;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const atLimit = attachments.length >= MAX_COMMENT_ATTACHMENTS;

  const handleFiles = async (files: FileList | null): Promise<void> => {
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
          const uploaded = await uploadSlideCommentImage(file.name || "comment-image", dataUrl);
          const kind = String(uploaded.kind ?? "");
          const mime: SlideCommentAttachment["mime"] =
            kind === "png"
              ? "image/png"
              : kind === "jpeg"
                ? "image/jpeg"
                : kind === "webp"
                  ? "image/webp"
                  : "image/gif";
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
  };

  return (
    <div className="slide-comment-attachments" data-testid="slide-comment-attach-strip">
      {attachments.map((attachment, index) => (
        <div className="slide-comment-attach-item" data-testid="slide-comment-attach-preview" key={attachment.url}>
          <img
            src={attachment.url}
            alt={commentAttachmentName(attachment)}
            title={`${commentAttachmentName(attachment)} · ${commentAttachmentSizeLabel(attachment.size)}`}
          />
          <button
            type="button"
            className="slide-comment-attach-remove"
            data-testid="slide-comment-attach-remove"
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
        className="slide-comment-attach-btn"
        data-testid="slide-comment-attach"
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
        data-testid="slide-comment-attach-input"
        onChange={(event) => {
          const input = event.currentTarget;
          void handleFiles(input.files).finally(() => {
            input.value = "";
          });
        }}
      />
      {uploading ? (
        <span className="slide-comment-attach-status" data-testid="slide-comment-attach-status" role="status">
          正在上传图片…
        </span>
      ) : null}
    </div>
  );
}

/**
 * 评论列表里的附件缩略图（Batch 13）：点击打开大图预览层
 * （`slide-comment-image-viewer`，Esc / 点击遮罩关闭）。
 */
function CommentAttachmentsView({
  attachments,
  onOpen,
}: {
  attachments?: SlideCommentAttachment[];
  onOpen: (attachment: SlideCommentAttachment) => void;
}) {
  if (!attachments?.length) return null;
  return (
    <div className="slide-comment-attachments-view">
      {attachments.map((attachment) => (
        <button
          key={attachment.url}
          type="button"
          className="slide-comment-attachment"
          data-testid="slide-comment-attachment"
          title={`${commentAttachmentName(attachment)} · ${commentAttachmentSizeLabel(attachment.size)}（点击查看大图）`}
          onClick={() => onOpen(attachment)}
        >
          <img src={attachment.url} alt={commentAttachmentName(attachment)} loading="lazy" />
        </button>
      ))}
    </div>
  );
}

/** 大图预览层：Esc / 点击遮罩 / 右上角关闭（capture 阶段拦截 Esc，避免同时关闭抽屉）。 */
function CommentImageViewer({ attachment, onClose }: { attachment: SlideCommentAttachment; onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);
  return (
    <div
      className="slide-comment-image-viewer"
      data-testid="slide-comment-image-viewer"
      role="dialog"
      aria-modal="true"
      aria-label="图片预览"
      onClick={onClose}
    >
      <figure className="slide-comment-image-viewer-inner" onClick={(event) => event.stopPropagation()}>
        <img src={attachment.url} alt={commentAttachmentName(attachment)} />
        <figcaption>
          {commentAttachmentName(attachment)} · {commentAttachmentSizeLabel(attachment.size)}
        </figcaption>
      </figure>
      <button
        type="button"
        className="slide-comment-image-viewer-close"
        data-testid="slide-comment-image-viewer-close"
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

export function CommentsPanel({
  deck,
  threads,
  loading,
  error,
  activeSlideId,
  elementId,
  onJump,
  onCreate,
  onReply,
  onResolve,
  onDelete,
  onRefresh,
  onClose,
  notify,
}: CommentsPanelProps) {
  const groups = groupCommentsBySlide(threads, deck.slides);
  const unresolved = unresolvedRootCount(threads);
  const total = commentCount(threads);
  const [draft, setDraft] = useState("");
  const [draftAttachments, setDraftAttachments] = useState<SlideCommentAttachment[]>([]);
  const [replyFor, setReplyFor] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [replyAttachments, setReplyAttachments] = useState<SlideCommentAttachment[]>([]);
  const [imageViewer, setImageViewer] = useState<SlideCommentAttachment | null>(null);
  const [busy, setBusy] = useState(false);
  const activeIndex = deck.slides.findIndex((slide) => slide.id === activeSlideId);
  const quickTarget = `${activeIndex >= 0 ? `第 ${activeIndex + 1} 页` : "当前页"}${elementId ? " · 选中元素" : ""}`;

  const submitCreate = async (): Promise<void> => {
    const body = draft.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      const ok = await onCreate({
        slideId: activeSlideId,
        ...(elementId ? { elementId } : {}),
        body,
        ...(draftAttachments.length ? { attachments: draftAttachments } : {}),
      });
      if (ok) {
        setDraft("");
        setDraftAttachments([]);
      }
    } finally {
      setBusy(false);
    }
  };

  const submitReply = async (parentId: string): Promise<void> => {
    const body = replyDraft.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      const ok = await onReply(parentId, body, replyAttachments.length ? replyAttachments : undefined);
      if (ok) {
        setReplyDraft("");
        setReplyAttachments([]);
        setReplyFor(null);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="slides-comments-panel" data-testid="slides-comments-panel" role="dialog" aria-label="评论">
      <header className="slides-comments-head">
        <strong>评论</strong>
        <span className="office-hint slides-comments-summary" data-testid="slides-comments-summary">
          {total ? `${threads.length} 条线程 · ${total} 条评论 · 未解决 ${unresolved}` : "还没有评论"}
        </span>
        <button
          type="button"
          className="office-btn ghost icon"
          data-testid="slides-comments-refresh"
          title="刷新评论"
          aria-label="刷新评论"
          onClick={onRefresh}
        >
          ↻
        </button>
        <button
          type="button"
          className="office-btn ghost icon"
          data-testid="slides-comments-close"
          title="关闭评论"
          aria-label="关闭评论"
          onClick={onClose}
        >
          ✕
        </button>
      </header>

      <section className="slides-comment-composer" aria-label="发表评论">
        <div className="slides-comment-composer-head">
          <span className="office-chip" data-testid="slides-comment-target">
            {quickTarget}
          </span>
          <span className="office-hint">点击「发表」后评论出现在当前页{elementId ? "的元素上" : ""}</span>
        </div>
        <textarea
          className="office-input slides-comment-input"
          data-testid="slides-comment-input"
          aria-label="评论内容"
          title="评论内容（≤4000 字，Ctrl/Cmd+Enter 发表）"
          placeholder="写下评论，或先选中一个元素再评论"
          rows={2}
          maxLength={4000}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void submitCreate();
            }
          }}
        />
        <CommentAttachmentPicker
          attachments={draftAttachments}
          onChange={setDraftAttachments}
          notify={notify}
          disabled={busy}
        />
        <button
          type="button"
          className="office-btn primary"
          data-testid="slides-comment-add"
          title="在当前页发表评论（Ctrl/Cmd+Enter）"
          disabled={!draft.trim() || busy}
          onClick={() => void submitCreate()}
        >
          发表评论
        </button>
      </section>

      {error ? (
        <div className="slides-comments-error" data-testid="slides-comments-error" role="alert">
          {error}
          <button type="button" className="office-btn ghost" onClick={onRefresh}>
            重试
          </button>
        </div>
      ) : null}

      <div className="slides-comments-list" data-testid="slides-comments-list">
        {loading && !groups.length ? <div className="slides-comments-empty">正在加载评论…</div> : null}
        {!loading && !groups.length ? (
          <div className="slides-comments-empty" data-testid="slides-comments-empty">
            还没有评论。在顶栏选中一页或元素后，在上方输入框写下第一条评论。
          </div>
        ) : null}

        {groups.map((group) => (
          <section
            className={`slides-comment-group ${group.slideId === activeSlideId ? "active" : ""}`}
            data-testid="slides-comment-group"
            data-slide-id={group.slideId}
            key={group.slideId}
          >
            <header className="slides-comment-group-head">
              <button
                type="button"
                className="slides-comment-group-title"
                data-testid="slides-comment-group-jump"
                title="跳到这一页"
                onClick={() => onJump(group.slideId)}
              >
                {group.label}
              </button>
              <span className="office-hint">
                {group.threads.length} 条线程{group.unresolved ? ` · 未解决 ${group.unresolved}` : " · 已全部解决"}
              </span>
            </header>

            {group.threads.map((thread) => (
              <article
                className={`slide-comment-thread ${thread.resolved ? "resolved" : ""}`}
                data-testid="slide-comment-thread"
                data-comment-id={thread.id}
                data-slide-id={thread.slideId}
                data-resolved={thread.resolved ? "1" : "0"}
                key={thread.id}
              >
                <div className="slide-comment-thread-head">
                  <span className="slide-comment-author">{thread.author}</span>
                  <span className="slide-comment-time office-hint">{formatCommentTime(thread.createdAt)}</span>
                  <span className="slide-comment-state office-chip">
                    {thread.resolved ? "✅ 已解决" : "💬 未解决"}
                  </span>
                </div>
                <button
                  type="button"
                  className="slide-comment-jump"
                  data-testid="slides-comment-jump"
                  data-element-id={thread.elementId}
                  title={`${commentLocationLabel(thread, deck.slides)} · 点击跳转并选中${thread.elementId ? "元素" : "页面"}`}
                  onClick={() => onJump(thread.slideId, thread.elementId)}
                >
                  <span className="slide-comment-location office-hint">
                    {commentLocationLabel(thread, deck.slides)}
                  </span>
                  <span className="slide-comment-body">{thread.body}</span>
                </button>
                <CommentAttachmentsView attachments={thread.attachments} onOpen={setImageViewer} />

                {thread.replies.length ? (
                  <div className="slide-comment-replies">
                    {thread.replies.map((reply) => (
                      <div className="slide-comment-reply" data-testid="slide-comment-reply" data-comment-id={reply.id} key={reply.id}>
                        <span className="slide-comment-author">{reply.author}</span>
                        <span className="slide-comment-time office-hint">{formatCommentTime(reply.createdAt)}</span>
                        <span className="slide-comment-body">{reply.body}</span>
                        <CommentAttachmentsView attachments={reply.attachments} onOpen={setImageViewer} />
                        <button
                          type="button"
                          className="office-btn ghost icon slide-comment-delete"
                          data-testid="slides-comment-delete"
                          data-comment-id={reply.id}
                          title="删除回复"
                          aria-label="删除回复"
                          onClick={() => void onDelete(reply.id)}
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}

                <footer className="slide-comment-actions">
                  <button
                    type="button"
                    className="office-btn ghost"
                    data-testid="slides-comment-resolve"
                    data-comment-id={thread.id}
                    title={thread.resolved ? "重新打开该线程" : "把整个线程标记为已解决"}
                    onClick={() => void onResolve(thread.id, !thread.resolved)}
                  >
                    {thread.resolved ? "重新打开" : "解决"}
                  </button>
                  <button
                    type="button"
                    className="office-btn ghost"
                    data-testid="slides-comment-reply-toggle"
                    data-comment-id={thread.id}
                    title="回复该评论"
                    onClick={() => {
                      setReplyFor((current) => (current === thread.id ? null : thread.id));
                      setReplyDraft("");
                      setReplyAttachments([]);
                    }}
                  >
                    回复
                  </button>
                  <button
                    type="button"
                    className="office-btn ghost danger"
                    data-testid="slides-comment-delete"
                    data-comment-id={thread.id}
                    title="删除评论（连带回复）"
                    onClick={() => void onDelete(thread.id)}
                  >
                    删除
                  </button>
                  <span className="office-hint slide-comment-count">
                    {commentBadgeText(thread.replies.length + 1)} 条
                  </span>
                </footer>

                {replyFor === thread.id ? (
                  <div className="slide-comment-reply-box">
                    <textarea
                      className="office-input slides-comment-input"
                      data-testid="slides-comment-reply-input"
                      aria-label="回复内容"
                      placeholder={`回复 ${thread.author}`}
                      title={`回复「${commentThreadTitle(thread)}」（≤4000 字）`}
                      rows={2}
                      maxLength={4000}
                      value={replyDraft}
                      onChange={(event) => setReplyDraft(event.target.value)}
                    />
                    <CommentAttachmentPicker
                      attachments={replyAttachments}
                      onChange={setReplyAttachments}
                      notify={notify}
                      disabled={busy}
                    />
                    <button
                      type="button"
                      className="office-btn primary"
                      data-testid="slides-comment-reply"
                      data-comment-id={thread.id}
                      disabled={!replyDraft.trim() || busy}
                      onClick={() => void submitReply(thread.id)}
                    >
                      回复
                    </button>
                  </div>
                ) : null}
              </article>
            ))}
          </section>
        ))}
      </div>

      <footer className="slides-comments-foot office-hint">
        评论保存在独立表，不写入演示内容、不推进 revision；可附带 ≤4 张图片（单张 ≤5MB）。删除页/元素时服务端会级联清理对应评论。
      </footer>

      {imageViewer ? <CommentImageViewer attachment={imageViewer} onClose={() => setImageViewer(null)} /> : null}
    </aside>
  );
}
