/**
 * 「与文档对话」（Ask AI）面板（Batch 13）。
 *
 * 纯展示 + 交互组件：状态（消息 / 输入 / loading / 错误 / 选区）由 Editor 持有，
 * 这里只负责聊天式界面与回调：
 *   - 消息列表：用户 / 助手气泡（助手回答用轻量 Markdown 渲染，与 AI 面板同一套清洗）；
 *   - 输入框：Enter 发送、Shift+Enter 换行、输入法组合中不拦截；
 *   - 选区标签「基于选中内容」（可清除 = 改为整篇问答）；
 *   - 引用块列表：序号 + 片段，点击由 Editor 滚动定位并高亮对应块；
 *   - 回答操作：插入文末 / 插入到光标后 / 复制，插入后由 Editor 给出提示。
 */
import { useEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { renderAiMarkdownHtml } from "./ai";
import {
  citationIndexLabel,
  citationSnippet,
  MAX_ASK_QUESTION_CHARS,
  type AskChatMessage,
} from "./ask";
import { Modal } from "./ui";

export interface DocsAskPanelProps {
  /** 打开面板时捕获的选区文本；空串 = 整篇问答。 */
  selectionText: string;
  messages: AskChatMessage[];
  input: string;
  busy: boolean;
  error: string | null;
  /** 插入成功后的内联提示（与 toast 同时出现，便于面板内确认）。 */
  notice: string | null;
  /** 文档锁定：仍可问答 / 复制，但禁用插入。 */
  locked: boolean;
  onInputChange: (value: string) => void;
  onSend: () => void;
  onClose: () => void;
  onClear: () => void;
  onClearSelection: () => void;
  onCitationClick: (blockId: string) => void;
  onInsert: (message: AskChatMessage, mode: "end" | "after" | "copy") => void;
}

export function AskPanel({
  selectionText,
  messages,
  input,
  busy,
  error,
  notice,
  locked,
  onInputChange,
  onSend,
  onClose,
  onClear,
  onClearSelection,
  onCitationClick,
  onInsert,
}: DocsAskPanelProps) {
  const listRef = useRef<HTMLDivElement | null>(null);

  // 新消息 / loading 时把消息列表滚到底部，保证「最新回答」始终可见。
  useEffect(() => {
    const node = listRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages, busy]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== "Enter") return;
    // Shift+Enter 换行交给 textarea 默认行为；输入法组合中的 Enter 是选词，不发送。
    if (event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!busy && input.trim()) onSend();
  };

  return (
    <Modal title="与文档对话" onClose={onClose} width={760}>
      <div className="doc-ask-panel" data-testid="docs-ask">
        <div className="doc-ask-head">
          <span className="doc-ask-hint">
            AI 会先从本文档检索相关片段（最多 5 个引用块）再回答；回答可插入正文。
          </span>
          <div className="doc-ask-head-actions">
            <button
              type="button"
              className="office-btn ghost"
              data-testid="docs-ask-clear"
              disabled={busy || (messages.length === 0 && !error && !notice)}
              onClick={onClear}
              title="清空当前对话（不影响文档内容）"
            >
              清空对话
            </button>
            <button
              type="button"
              className="office-btn ghost"
              data-testid="docs-ask-close"
              onClick={onClose}
              title="关闭（Esc）"
            >
              关闭
            </button>
          </div>
        </div>

        {selectionText ? (
          <div className="doc-ask-selection-tag" data-testid="docs-ask-selection-tag">
            <span className="doc-ask-selection-text">基于选中内容：{citationSnippet(selectionText, 80)}</span>
            <button
              type="button"
              className="doc-ask-selection-clear"
              data-testid="docs-ask-selection-clear"
              onClick={onClearSelection}
              title="清除选区，改为整篇文档问答"
              aria-label="清除选区"
            >
              ×
            </button>
          </div>
        ) : null}

        <div className="doc-ask-messages" data-testid="docs-ask-messages" ref={listRef}>
          {messages.length === 0 ? (
            <div className="doc-ask-empty" data-testid="docs-ask-empty">
              <strong>问点什么吧</strong>
              <span>例如「这篇文档的结论是什么？」「营收增长了多少？」「第三节讲了哪些风险？」</span>
              <span>有选区时自动带入选区，按选中内容回答；没有选区则检索整篇文档。</span>
            </div>
          ) : null}
          {messages.map((message) => (
            <div
              key={message.id}
              className={`doc-ask-message ${message.role}${message.error ? " error" : ""}`}
              data-testid="docs-ask-message"
              data-role={message.role}
            >
              <div className="doc-ask-bubble">
                {message.role === "assistant" && !message.error ? (
                  <div
                    className="doc-ask-answer"
                    data-testid="docs-ask-answer"
                    dangerouslySetInnerHTML={{ __html: renderAiMarkdownHtml(message.text) }}
                  />
                ) : (
                  <div className="doc-ask-text">{message.text}</div>
                )}
              </div>
              {message.role === "assistant" && message.model ? (
                <div className="doc-ask-meta" data-testid="docs-ask-model">
                  模型：{message.model}
                </div>
              ) : null}
              {message.role === "assistant" && message.citations?.length ? (
                <div className="doc-ask-citations" data-testid="docs-ask-citations">
                  {message.citations.map((citation, index) => (
                    <button
                      key={`${citation.blockId}-${index}`}
                      type="button"
                      className="doc-ask-citation"
                      data-testid="docs-ask-citation"
                      data-block-id={citation.blockId}
                      title="点击定位到正文并高亮对应引用块"
                      onClick={() => onCitationClick(citation.blockId)}
                    >
                      <span className="doc-ask-citation-index">{citationIndexLabel(index)}</span>
                      <span className="doc-ask-citation-text" data-testid="docs-ask-citation-text">
                        {citationSnippet(citation.text)}
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
              {message.role === "assistant" && !message.error && message.text ? (
                <div className="doc-ask-actions">
                  <button
                    type="button"
                    className="office-btn"
                    data-testid="docs-ask-insert-end"
                    disabled={busy || locked}
                    title={locked ? "文档已锁定，解锁后才能插入" : "按 Markdown 解析成块并追加到文档末尾"}
                    onClick={() => onInsert(message, "end")}
                  >
                    插入文末
                  </button>
                  <button
                    type="button"
                    className="office-btn"
                    data-testid="docs-ask-insert-after"
                    disabled={busy || locked}
                    title={locked ? "文档已锁定，解锁后才能插入" : "插入到当前光标所在块之后"}
                    onClick={() => onInsert(message, "after")}
                  >
                    插入到光标后
                  </button>
                  <button
                    type="button"
                    className="office-btn ghost"
                    data-testid="docs-ask-copy"
                    disabled={busy}
                    onClick={() => onInsert(message, "copy")}
                  >
                    复制
                  </button>
                </div>
              ) : null}
            </div>
          ))}
          {busy ? (
            <div className="doc-ask-loading" data-testid="docs-ask-loading" role="status">
              <span className="office-spinner" aria-hidden />
              正在检索文档并生成回答…（通常需要几秒）
            </div>
          ) : null}
        </div>

        {error ? (
          <div className="doc-ask-error" data-testid="docs-ask-error" role="alert">
            {error}
          </div>
        ) : null}
        {notice ? (
          <div className="doc-ask-notice" data-testid="docs-ask-inserted" role="status">
            {notice}
          </div>
        ) : null}

        <div className="doc-ask-input-row">
          <textarea
            className="office-input doc-ask-input"
            data-testid="docs-ask-input"
            value={input}
            rows={3}
            maxLength={MAX_ASK_QUESTION_CHARS}
            placeholder="输入关于本文档的问题，Enter 发送 / Shift+Enter 换行"
            disabled={busy}
            autoFocus
            onChange={(event) => onInputChange(event.target.value)}
            onKeyDown={handleKeyDown}
          />
          <div className="doc-ask-send-col">
            <button
              type="button"
              className="office-btn primary"
              data-testid="docs-ask-send"
              disabled={busy || !input.trim()}
              onClick={onSend}
            >
              {busy ? "回答中…" : "发送"}
            </button>
            <span className="doc-ask-count">
              {input.length}/{MAX_ASK_QUESTION_CHARS}
            </span>
          </div>
        </div>
      </div>
    </Modal>
  );
}
