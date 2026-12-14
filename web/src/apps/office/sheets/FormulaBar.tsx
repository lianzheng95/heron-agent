/**
 * 在线表格 — 名称框 + 公式栏（支持 112 函数自动补全、实时参数签名卡、F4 绝对/相对引用切换、Shift+Enter/Shift+Tab 双向提交）。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  analyzeFormulaAtCaret,
  applyFormulaSuggestion,
  cycleReferenceAbsoluteAtCaret,
} from "./formula-catalog";
import type { MoveAfterCommit } from "./types";

export interface FormulaBarProps {
  /** 名称框显示的区域文本（如 A1 或 A1:D5）。 */
  nameValue: string;
  /** 当前单元格的原始输入或编辑中的草稿。 */
  formulaValue: string;
  editing: boolean;
  onNameCommit: (value: string) => void;
  onFormulaChange: (value: string, caret?: number) => void;
  onFormulaCaretChange?: (caret: number) => void;
  onFormulaCommit: (move: MoveAfterCommit) => void;
  onFormulaCancel: () => void;
}

export function FormulaBar(props: FormulaBarProps) {
  const [nameDraft, setNameDraft] = useState(props.nameValue);
  const [focused, setFocused] = useState(false);
  const [caret, setCaret] = useState(props.formulaValue.length);
  const [suggestIndex, setSuggestIndex] = useState(0);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const formulaRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setNameDraft(props.nameValue);
  }, [props.nameValue]);

  useEffect(() => {
    const el = formulaRef.current;
    if (el && document.activeElement === el) {
      setCaret(el.selectionStart ?? props.formulaValue.length);
    } else {
      setCaret(props.formulaValue.length);
    }
  }, [props.formulaValue]);

  const analysis = useMemo(
    () => (focused ? analyzeFormulaAtCaret(props.formulaValue, caret) : { isFormula: false, suggest: null, callHint: null }),
    [focused, props.formulaValue, caret],
  );

  useEffect(() => {
    setSuggestIndex(0);
  }, [analysis.suggest?.prefix, analysis.suggest?.tokenStart]);

  const syncCaret = (el: HTMLInputElement | null) => {
    if (!el) return;
    const pos = el.selectionStart ?? el.value.length;
    setCaret(pos);
    props.onFormulaCaretChange?.(pos);
  };

  const acceptSuggestion = (fnName: string) => {
    if (!analysis.suggest) return;
    const next = applyFormulaSuggestion(props.formulaValue, analysis.suggest, fnName);
    props.onFormulaChange(next.text, next.caret);
    setCaret(next.caret);
    props.onFormulaCaretChange?.(next.caret);
    window.requestAnimationFrame(() => {
      const el = formulaRef.current;
      if (el) {
        el.focus({ preventScroll: true });
        try {
          el.setSelectionRange(next.caret, next.caret);
        } catch {
          // ignore
        }
      }
    });
  };

  // 注意：这里刻意不在 `props.editing` 变化时抢焦点。
  // 单元格内编辑（键入 / F2 / 双击）的焦点必须留在网格的 textarea 上；
  // 公式栏编辑由用户自己点击公式栏开始，浏览器焦点本来就在输入框里。
  return (
    <div className="sh-formula-bar">
      <input
        ref={nameRef}
        className="sh-name-box"
        data-testid="sheet-name-box"
        value={nameDraft}
        aria-label="名称框：输入单元格或区域地址"
        title="名称框：输入 A1 / A1:D20 / Sheet1!A1:B2 跳转"
        spellCheck={false}
        onChange={(event) => setNameDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            props.onNameCommit(nameDraft);
            formulaRef.current?.focus();
          } else if (event.key === "Escape") {
            setNameDraft(props.nameValue);
            event.currentTarget.blur();
          }
        }}
        onBlur={() => setNameDraft(props.nameValue)}
      />
      <span className="sh-fx" aria-hidden title="公式栏（支持 = 函数补全、点选单元格引用与 F4 锁定引用）">
        fx
      </span>
      <div className="sh-formula-input-wrap">
        <input
          ref={formulaRef}
          className="sh-formula-input"
          data-testid="sheet-formula-bar"
          value={props.formulaValue}
          aria-label="公式栏：编辑当前单元格内容"
          title="公式栏：输入 = 开头的内容会被当作公式计算；支持 Tab 函数补全与 F4 切换 $A$1"
          placeholder="输入内容或以 = 开头的公式，例如 =SUM(A1:A10)"
          spellCheck={false}
          onFocus={(event) => {
            setFocused(true);
            syncCaret(event.currentTarget);
          }}
          onClick={(event) => syncCaret(event.currentTarget)}
          onKeyUp={(event) => syncCaret(event.currentTarget)}
          onSelect={(event) => syncCaret(event.currentTarget)}
          onChange={(event) => {
            const pos = event.target.selectionStart ?? event.target.value.length;
            setCaret(pos);
            props.onFormulaChange(event.target.value, pos);
          }}
          onKeyDown={(event) => {
            if (analysis.suggest && analysis.suggest.matches.length > 0) {
              const list = analysis.suggest.matches;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSuggestIndex((idx) => (idx + 1) % list.length);
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setSuggestIndex((idx) => (idx - 1 + list.length) % list.length);
                return;
              }
              if (event.key === "Tab" && !event.shiftKey) {
                event.preventDefault();
                const picked = list[Math.min(suggestIndex, list.length - 1)];
                if (picked) acceptSuggestion(picked.name);
                return;
              }
            }
            if (event.key === "F4") {
              const pos = event.currentTarget.selectionStart ?? props.formulaValue.length;
              const cycled = cycleReferenceAbsoluteAtCaret(props.formulaValue, pos);
              if (cycled) {
                event.preventDefault();
                props.onFormulaChange(cycled.text, cycled.caret);
                setCaret(cycled.caret);
                const el = event.currentTarget;
                window.requestAnimationFrame(() => {
                  try {
                    el.setSelectionRange(cycled.tokenStart, cycled.tokenEnd);
                  } catch {
                    // ignore
                  }
                });
                return;
              }
            }
            if (event.key === "Enter") {
              event.preventDefault();
              props.onFormulaCommit(event.shiftKey ? "up" : "down");
            } else if (event.key === "Tab") {
              event.preventDefault();
              props.onFormulaCommit(event.shiftKey ? "left" : "right");
            } else if (event.key === "Escape") {
              event.preventDefault();
              props.onFormulaCancel();
              event.currentTarget.blur();
            }
          }}
          onBlur={() => {
            setFocused(false);
            if (props.editing) props.onFormulaCommit("none");
          }}
        />
        {analysis.suggest && analysis.suggest.matches.length > 0 && (
          <div
            className="sh-formula-suggest"
            data-testid="sheet-formula-suggest"
            role="listbox"
            aria-label="公式函数补全"
          >
            {analysis.suggest.matches.map((entry, idx) => (
              <button
                key={entry.name}
                type="button"
                role="option"
                aria-selected={idx === suggestIndex}
                className={`sh-formula-suggest-item ${idx === suggestIndex ? "active" : ""}`}
                onMouseEnter={() => setSuggestIndex(idx)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  acceptSuggestion(entry.name);
                }}
              >
                <span className="sh-formula-fn-name">{entry.name}</span>
                <span className="sh-formula-fn-cat">{entry.category}</span>
                <span className="sh-formula-fn-desc">{entry.summary}</span>
              </button>
            ))}
          </div>
        )}
        {!analysis.suggest && analysis.callHint && (
          <div className="sh-formula-hint" data-testid="sheet-formula-hint" role="status">
            <div className="sh-formula-hint-sig">
              <strong>{analysis.callHint.entry.name}</strong>
              <span>(</span>
              {analysis.callHint.entry.params.map((param, idx) => (
                <span key={`${param}-${idx}`}>
                  {idx > 0 && <span className="sh-formula-hint-comma">, </span>}
                  <span className={idx === analysis.callHint!.activeParamIndex ? "sh-formula-param-active" : "sh-formula-param"}>
                    {param}
                  </span>
                </span>
              ))}
              <span>)</span>
            </div>
            <div className="sh-formula-hint-desc">{analysis.callHint.entry.summary}</div>
          </div>
        )}
      </div>
    </div>
  );
}
