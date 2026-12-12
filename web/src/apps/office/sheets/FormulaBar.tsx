/**
 * 在线表格 — 名称框 + 公式栏。
 *
 * 名称框显示/接受区域地址（A1、A1:D20、A:A、Sheet1!A1:B2）；
 * 公式栏展示并编辑当前单元格的原始输入（含公式），fx 图标沿用表格软件习惯。
 */
import { useEffect, useRef, useState } from "react";

export interface FormulaBarProps {
  /** 名称框显示的区域文本（如 A1 或 A1:D5）。 */
  nameValue: string;
  /** 当前单元格的原始输入或编辑中的草稿。 */
  formulaValue: string;
  editing: boolean;
  onNameCommit: (value: string) => void;
  onFormulaChange: (value: string) => void;
  onFormulaCommit: (move: "down" | "right" | "none") => void;
  onFormulaCancel: () => void;
}

export function FormulaBar(props: FormulaBarProps) {
  const [nameDraft, setNameDraft] = useState(props.nameValue);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const formulaRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setNameDraft(props.nameValue);
  }, [props.nameValue]);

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
      <span className="sh-fx" aria-hidden title="公式栏">
        fx
      </span>
      <input
        ref={formulaRef}
        className="sh-formula-input"
        data-testid="sheet-formula-bar"
        value={props.formulaValue}
        aria-label="公式栏：编辑当前单元格内容"
        title="公式栏：输入 = 开头的内容会被当作公式计算"
        placeholder="输入内容或以 = 开头的公式，例如 =SUM(A1:A10)"
        spellCheck={false}
        onChange={(event) => props.onFormulaChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            props.onFormulaCommit(event.shiftKey ? "none" : "down");
          } else if (event.key === "Tab") {
            event.preventDefault();
            props.onFormulaCommit(event.shiftKey ? "none" : "right");
          } else if (event.key === "Escape") {
            event.preventDefault();
            props.onFormulaCancel();
            event.currentTarget.blur();
          }
        }}
        onBlur={() => {
          if (props.editing) props.onFormulaCommit("none");
        }}
      />
    </div>
  );
}
