/**
 * 在线演示 AI 助手面板（Batch 8）。
 *
 * 纯展示组件：状态与请求全部在 `editor.tsx` 里（`runSlideAi` 只读、不推进 revision）；
 * 本组件只负责动作选择、主题/页数/指令输入、结果预览与「追加为新页面 / 填入备注 / 复制」。
 *
 * 锚点（测试与文档共用）：
 *   slides-ai / slides-ai-close / slides-ai-actions / slides-ai-action-<action> /
 *   slides-ai-context / slides-ai-topic / slides-ai-pages / slides-ai-instruction /
 *   slides-ai-run / slides-ai-loading / slides-ai-error / slides-ai-result /
 *   slides-ai-preview / slides-ai-outline / slides-ai-outline-page / slides-ai-model /
 *   slides-ai-append / slides-ai-apply-notes / slides-ai-copy
 */
import {
  MAX_AI_INSTRUCTION,
  MAX_AI_PAGES,
  MAX_AI_TOPIC,
  SLIDES_AI_ACTION_OPTIONS,
  outlineSummaryText,
  renderSlidesAiMarkdownHtml,
  slidesAiActionLabel,
  type SlidesAiResultState,
} from "./ai";
import type { SlidesAiAction } from "./types";

export interface SlidesAiPanelProps {
  /** 演示标题（面板头部展示）。 */
  deckTitle: string;
  /** 当前页说明（「第 2 / 9 页 · 标题和内容」）。 */
  slideLabel: string;
  action: SlidesAiAction;
  topic: string;
  pages: number;
  instruction: string;
  loading: boolean;
  /** 追加页面 / 填入备注进行中（与 loading 分开，避免重复触发）。 */
  busy: boolean;
  error: string;
  result: SlidesAiResultState | null;
  onActionChange: (action: SlidesAiAction) => void;
  onTopicChange: (topic: string) => void;
  onPagesChange: (pages: number) => void;
  onInstructionChange: (instruction: string) => void;
  onRun: () => void;
  onAppendOutline: () => void;
  onApplyNotes: () => void;
  onCopy: () => void;
  onClose: () => void;
}

/** 复制内容：大纲用结构化摘要，其它动作用纯文本。 */
export function copyTextOf(result: SlidesAiResultState): string {
  if (result.action === "outline" && result.slides.length) return outlineSummaryText(result.slides);
  return result.text;
}

export function SlidesAiPanel({
  deckTitle,
  slideLabel,
  action,
  topic,
  pages,
  instruction,
  loading,
  busy,
  error,
  result,
  onActionChange,
  onTopicChange,
  onPagesChange,
  onInstructionChange,
  onRun,
  onAppendOutline,
  onApplyNotes,
  onCopy,
  onClose,
}: SlidesAiPanelProps) {
  const option = SLIDES_AI_ACTION_OPTIONS.find((entry) => entry.action === action) ?? SLIDES_AI_ACTION_OPTIONS[0];
  const disabled = loading || busy;
  const canRun = !disabled && (!option.needsTopic || topic.trim().length > 0);
  const outline = result?.action === "outline" ? (result.slides ?? []) : [];

  return (
    <aside className="slides-ai-panel" data-testid="slides-ai" role="dialog" aria-label="AI 演示助手">
      <header className="slides-ai-head">
        <strong className="slides-ai-title">✨ AI 演示助手</strong>
        <span className="office-hint slides-ai-deck" title={deckTitle || "未命名演示"}>
          {deckTitle || "未命名演示"}
        </span>
        <button
          type="button"
          className="office-btn ghost icon"
          data-testid="slides-ai-close"
          title="关闭 AI 面板"
          aria-label="关闭 AI 面板"
          onClick={onClose}
        >
          ✕
        </button>
      </header>

      <div className="slides-ai-actions" data-testid="slides-ai-actions" role="group" aria-label="AI 动作">
        {SLIDES_AI_ACTION_OPTIONS.map((entry) => (
          <button
            key={entry.action}
            type="button"
            className={`office-btn ghost slides-ai-action ${action === entry.action ? "active" : ""}`}
            data-testid={`slides-ai-action-${entry.action}`}
            title={entry.hint}
            aria-pressed={action === entry.action}
            disabled={disabled}
            onClick={() => onActionChange(entry.action)}
          >
            <span aria-hidden>{entry.icon}</span> {entry.label}
          </button>
        ))}
      </div>

      <p className="slides-ai-hint" data-testid="slides-ai-action-hint">
        {option.hint}
      </p>
      <p className="office-hint slides-ai-context" data-testid="slides-ai-context">
        当前页：{slideLabel || "第 1 页"}
        {option.needsTopic ? "（大纲会追加到当前页之后）" : ""}
      </p>

      {option.needsTopic ? (
        <>
          <label className="office-field">
            <span>主题 / 背景（必填）</span>
            <input
              className="office-input"
              data-testid="slides-ai-topic"
              value={topic}
              maxLength={MAX_AI_TOPIC}
              placeholder="例如：面向管理层的 Q4 经营复盘，强调增长与降本"
              onChange={(event) => onTopicChange(event.target.value)}
            />
          </label>
          <label className="office-field">
            <span>期望页数</span>
            <select
              className="office-select"
              data-testid="slides-ai-pages"
              value={pages}
              onChange={(event) => onPagesChange(Number(event.target.value))}
            >
              {Array.from({ length: MAX_AI_PAGES }, (_, index) => index + 1).map((count) => (
                <option key={count} value={count}>
                  {count} 页
                </option>
              ))}
            </select>
          </label>
        </>
      ) : null}

      <label className="office-field">
        <span>额外要求（可选）</span>
        <input
          className="office-input"
          data-testid="slides-ai-instruction"
          value={instruction}
          maxLength={MAX_AI_INSTRUCTION}
          placeholder="例如：语气正式一点 / 面向新人 / 控制在 200 字以内"
          onChange={(event) => onInstructionChange(event.target.value)}
        />
      </label>

      <div className="slides-ai-run-row">
        <button type="button" className="office-btn primary" data-testid="slides-ai-run" disabled={!canRun} onClick={onRun}>
          {loading ? "生成中…" : `${option.icon} ${option.label}`}
        </button>
        {!topic.trim() && option.needsTopic ? (
          <span className="office-hint" data-testid="slides-ai-needs-topic">
            请先填写主题
          </span>
        ) : null}
      </div>

      {loading ? (
        <div className="slides-ai-loading" data-testid="slides-ai-loading" role="status">
          <span className="office-spinner" aria-hidden />
          正在调用已配置的模型生成中…（通常需要几秒）
        </div>
      ) : null}
      {error ? (
        <div className="slides-ai-error" data-testid="slides-ai-error" role="alert">
          {error}
        </div>
      ) : null}
      {!result && !loading && !error ? (
        <p className="office-hint slides-ai-empty" data-testid="slides-ai-empty">
          选择动作并点击生成；结果会先预览，确认后再追加页面 / 填入备注（不会自动改动演示）。
        </p>
      ) : null}

      {result ? (
        <section className="slides-ai-result" data-testid="slides-ai-result" data-action={result.action}>
          <div className="slides-ai-result-meta">
            <span>{slidesAiActionLabel(result.action)}</span>
            <span data-testid="slides-ai-model">模型：{result.model}</span>
          </div>
          {result.action === "outline" ? (
            outline.length ? (
              <div className="slides-ai-outline" data-testid="slides-ai-outline">
                <div className="office-hint">共 {outline.length} 页，版式与要点可追加后在编辑器里继续调整</div>
                {outline.map((page, index) => (
                  <div
                    className="slides-ai-outline-page"
                    data-testid="slides-ai-outline-page"
                    data-layout={page.layout}
                    key={`${index}-${page.title}`}
                  >
                    <div className="slides-ai-outline-title" data-testid="slides-ai-outline-title">
                      {index + 1}. {page.title}
                    </div>
                    {page.bullets.length ? (
                      <ul>
                        {page.bullets.map((bullet, bulletIndex) => (
                          <li data-testid="slides-ai-outline-bullet" key={`${bulletIndex}-${bullet}`}>
                            {bullet}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <div className="office-hint">（无要点）</div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="slides-ai-error" data-testid="slides-ai-outline-empty">
                AI 没有返回可用的结构化大纲：请重试，或在主题里补充页数/结构要求。
              </div>
            )
          ) : (
            <div
              className="slides-ai-preview"
              data-testid="slides-ai-preview"
              // 渲染前已对模型输出转义（renderSlidesAiMarkdownHtml），不会注入脚本。
              dangerouslySetInnerHTML={{ __html: renderSlidesAiMarkdownHtml(result.text) }}
            />
          )}
        </section>
      ) : null}

      <footer className="slides-ai-footer">
        {result?.action === "outline" ? (
          <button
            type="button"
            className="office-btn primary"
            data-testid="slides-ai-append"
            disabled={busy || !outline.length}
            title="逐页调用现有新增页面端点，把大纲追加到当前页之后（revision 语义不变）"
            onClick={onAppendOutline}
          >
            {busy ? "追加中…" : `⤵ 追加为新页面（${outline.length} 页）`}
          </button>
        ) : null}
        {result?.action === "notes" ? (
          <button
            type="button"
            className="office-btn primary"
            data-testid="slides-ai-apply-notes"
            disabled={busy || !result.text.trim()}
            title="把 AI 结果填入当前页的演讲者备注"
            onClick={onApplyNotes}
          >
            📝 填入当前页备注
          </button>
        ) : null}
        {result ? (
          <button type="button" className="office-btn" data-testid="slides-ai-copy" disabled={busy} onClick={onCopy}>
            复制
          </button>
        ) : null}
        <span className="slides-ai-spacer" />
        <button type="button" className="office-btn ghost" data-testid="slides-ai-close-footer" onClick={onClose}>
          关闭
        </button>
      </footer>
    </aside>
  );
}
