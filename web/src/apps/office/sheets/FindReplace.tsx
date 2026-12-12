/**
 * 在线表格 — 查找与替换面板（Batch 15 增强）。
 *
 * 在工作簿所有单元格（原始输入 + 计算后的显示文本）里查找；支持正则表达式、
 * 区域限定（A1:D20 / Sheet1!A1:D20）、区分大小写、整单元格匹配；点击命中项跳转，
 * 支持逐个替换与全部替换。Esc 关闭（由编辑器统一监听）。
 */
import type { FindHit } from "./types";

export interface FindReplaceProps {
  open: boolean;
  query: string;
  replacement: string;
  hits: FindHit[];
  activeIndex: number;
  caseSensitive: boolean;
  /** Batch 15：正则 / 整格 / 区域选项与匹配统计。 */
  regex: boolean;
  wholeCell: boolean;
  rangeText: string;
  /** 命中的总出现次数（单格多次命中累加）。 */
  matchCount: number;
  /** 非法正则 / 非法区域的中文错误。 */
  error?: string;
  truncated?: boolean;
  onQueryChange: (value: string) => void;
  onReplacementChange: (value: string) => void;
  onCaseSensitiveChange: (value: boolean) => void;
  onRegexChange: (value: boolean) => void;
  onWholeCellChange: (value: boolean) => void;
  onRangeChange: (value: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onGoTo: (hit: FindHit) => void;
  onReplaceOne: () => void;
  onReplaceAll: () => void;
  onClose: () => void;
}

export function FindReplace(props: FindReplaceProps) {
  if (!props.open) return null;
  const countText = props.query
    ? props.hits.length
      ? `${props.activeIndex + 1}/${props.hits.length}`
      : "无结果"
    : "";
  return (
    <div className="sh-find-panel" role="dialog" aria-label="查找与替换" data-testid="sheet-find-panel">
      <div className="sh-find-row">
        <input
          className="office-input sh-find-input"
          type="search"
          autoFocus
          value={props.query}
          placeholder="查找内容"
          aria-label="查找内容"
          data-testid="sheet-find-query"
          onChange={(event) => props.onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              if (event.shiftKey) props.onPrev();
              else props.onNext();
            } else if (event.key === "Escape") {
              event.preventDefault();
              props.onClose();
            }
          }}
        />
        <span className="sh-find-count" aria-live="polite" data-testid="sheet-find-count">
          {countText}
          {countText && props.hits.length > 1 ? ` · 共 ${props.matchCount} 处` : ""}
          {props.truncated ? "（已达 500 上限）" : ""}
        </span>
        <button type="button" className="office-btn ghost icon" title="上一个 (Shift+Enter)" aria-label="上一个" onClick={props.onPrev}>
          ↑
        </button>
        <button type="button" className="office-btn ghost icon" title="下一个 (Enter)" aria-label="下一个" onClick={props.onNext}>
          ↓
        </button>
        <button type="button" className="office-btn ghost icon" title="关闭 (Esc)" aria-label="关闭查找" onClick={props.onClose}>
          ✕
        </button>
      </div>
      <div className="sh-find-row">
        <input
          className="office-input sh-find-input"
          value={props.replacement}
          placeholder="替换为"
          aria-label="替换为"
          data-testid="sheet-find-replacement"
          onChange={(event) => props.onReplacementChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              props.onReplaceOne();
            } else if (event.key === "Escape") {
              event.preventDefault();
              props.onClose();
            }
          }}
        />
        <label className="sh-find-case">
          <input
            type="checkbox"
            checked={props.caseSensitive}
            data-testid="sheet-find-case"
            onChange={(event) => props.onCaseSensitiveChange(event.target.checked)}
          />
          区分大小写
        </label>
        <label className="sh-find-case" title="把查找内容当作正则表达式（支持 $1 捕获组替换）">
          <input
            type="checkbox"
            checked={props.regex}
            data-testid="sheet-find-regex"
            onChange={(event) => props.onRegexChange(event.target.checked)}
          />
          正则
        </label>
        <label className="sh-find-case" title="单元格内容必须与查找内容完全一致">
          <input
            type="checkbox"
            checked={props.wholeCell}
            data-testid="sheet-find-whole-cell"
            onChange={(event) => props.onWholeCellChange(event.target.checked)}
          />
          整格
        </label>
        <button type="button" className="office-btn" title="替换当前命中" data-testid="sheet-find-replace" onClick={props.onReplaceOne}>
          替换
        </button>
        <button type="button" className="office-btn primary" title="替换全部命中" data-testid="sheet-find-replace-all" onClick={props.onReplaceAll}>
          全部替换
        </button>
      </div>
      <div className="sh-find-row">
        <input
          className="office-input sh-find-range"
          value={props.rangeText}
          placeholder="限定区域（可选，如 A1:D20 或 Sheet1!A1:D20）"
          aria-label="查找区域"
          data-testid="sheet-find-range"
          onChange={(event) => props.onRangeChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              props.onClose();
            }
          }}
        />
        {props.error && (
          <span className="sh-find-error" role="alert" data-testid="sheet-find-error">
            {props.error}
          </span>
        )}
      </div>
      {props.query && props.hits.length > 0 && (
        <div className="sh-find-results" role="list">
          {props.hits.slice(0, 50).map((hit, index) => (
            <button
              key={`${hit.sheetId}-${hit.ref}`}
              type="button"
              role="listitem"
              className={`sh-find-result ${index === props.activeIndex ? "active" : ""}`}
              title={`${hit.sheetName}!${hit.ref}`}
              onClick={() => props.onGoTo(hit)}
            >
              <span className="sh-find-ref">
                {hit.sheetName}!{hit.ref}
              </span>
              <span className="sh-find-text">{hit.display || hit.input}</span>
            </button>
          ))}
          {props.hits.length > 50 && <span className="sh-find-more">…共 {props.hits.length} 个命中（列表显示前 50 个）</span>}
        </div>
      )}
    </div>
  );
}
