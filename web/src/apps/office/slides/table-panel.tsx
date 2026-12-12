/**
 * 画布内表格编辑器（Batch 2 创建，Batch 4 支持合并单元格）——单元格 contentEditable、
 * Tab 移动、Enter 换行 / Ctrl+Enter 新增行；点击选区 + Shift+点击扩展选区后可
 * 「合并选区 / 取消合并」；行列增删与列宽等完整操作在右侧属性面板「表格」区。
 *
 * 编辑直接写回父级 deck（`onChange` 传 rows/header/colWidths/merges 补丁），因此自动
 * 保存、撤销栈与协同冲突检测都沿用编辑器既有流程。
 */
import { useEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  MAX_TABLE_CELL,
  enterTableCell,
  insertTableColumn,
  insertTableRow,
  mergeSelection,
  nextTableCell,
  setTableCell,
  tableColumnCount,
  tableDataOf,
  tableDataPatch,
  tableMergeAt,
  tableMergeSummary,
  tableRenderGrid,
  tableSelectionRect,
  toggleTableHeader,
  unmergeSelection,
  type TableCellRef,
  type TableData,
} from "./table-editor";
import type { DeckTheme, TableElement } from "./types";

export interface TableEditorPanelProps {
  element: TableElement;
  theme: DeckTheme;
  onChange: (patch: Record<string, unknown>) => void;
  onClose: () => void;
}

interface EditableCellProps {
  value: string;
  style: CSSProperties;
  testId: string;
  onInput: (value: string) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  register: (node: HTMLDivElement | null) => void;
}

/** 单元格：contentEditable 非受控文本，仅在外部值变化时同步 DOM（不打断输入光标）。 */
function EditableCell({ value, style, testId, onInput, onKeyDown, register }: EditableCellProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = ref.current;
    if (node && node.innerText !== value) node.innerText = value;
  });
  return (
    <div
      ref={(node) => {
        ref.current = node;
        register(node);
      }}
      className="slide-table-cell"
      data-testid={testId}
      contentEditable
      suppressContentEditableWarning
      spellCheck={false}
      role="textbox"
      aria-label="表格单元格"
      style={style}
      onInput={(event) => onInput(event.currentTarget.innerText)}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => event.stopPropagation()}
    />
  );
}

export function TableEditorPanel({ element, theme, onChange, onClose }: TableEditorPanelProps) {
  const data = tableDataOf(element);
  const columns = tableColumnCount(data.rows);
  const cellNodes = useRef(new Map<string, HTMLDivElement>());
  const cellKey = (row: number, column: number): string => `${row}:${column}`;
  const apply = (next: TableData): void => onChange(tableDataPatch(next));
  /** Batch 4：选区（点击锚点，Shift+点击扩展）；用于合并 / 取消合并。 */
  const [selection, setSelection] = useState<{ anchor: TableCellRef; focus: TableCellRef } | null>(null);
  const grid = tableRenderGrid(data);
  const selectedRect = selection ? tableSelectionRect(selection.anchor, selection.focus) : null;
  const canMerge = Boolean(selectedRect && (selectedRect.rowspan > 1 || selectedRect.colspan > 1));
  const canUnmerge = Boolean(selection && tableMergeAt(data.merges, selection.anchor.row, selection.anchor.column));

  const selectCell = (row: number, column: number, extend: boolean): void => {
    setSelection((previous) => (extend && previous ? { ...previous, focus: { row, column } } : { anchor: { row, column }, focus: { row, column } }));
  };

  const isSelected = (row: number, column: number): boolean => {
    if (!selectedRect) return false;
    return (
      row >= selectedRect.r &&
      row < selectedRect.r + selectedRect.rowspan &&
      column >= selectedRect.c &&
      column < selectedRect.c + selectedRect.colspan
    );
  };

  const focusCell = (cell: TableCellRef): void => {
    window.requestAnimationFrame(() => cellNodes.current.get(cellKey(cell.row, cell.column))?.focus());
  };

  const handleCellKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>, row: number, column: number): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const step = nextTableCell(data, { row, column }, event.shiftKey ? -1 : 1);
      if (step.appendRow) {
        const next = insertTableRow(data, step.cell.row);
        apply(next);
        focusCell({ row: Math.min(step.cell.row, next.rows.length - 1), column: step.cell.column });
      } else {
        focusCell(step.cell);
      }
      return;
    }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      // Ctrl/Cmd+Enter：在当前行下方新增一行并把焦点移到新行的同一列。
      event.preventDefault();
      if (data.rows.length >= 60) return;
      const next = insertTableRow(data, row + 1);
      apply(next);
      focusCell({ row: row + 1, column });
      return;
    }
    // 普通 Enter：交给 contentEditable 插入换行（单元格内多行文本，Tab 才是移动）。
  };

  const headerCellStyle: CSSProperties = {
    border: `1px solid ${element.style?.borderColor ?? theme.accent2}`,
    padding: "6px 8px",
    fontSize: element.style?.fontSize ?? 16,
    fontWeight: 600,
    color: "#ffffff",
    background: element.style?.headerBg ?? theme.accent,
    textAlign: element.style?.align,
    minWidth: 90,
    maxWidth: 240,
    whiteSpace: "pre-wrap",
    outline: "none",
  };
  const bodyCellStyle: CSSProperties = {
    ...headerCellStyle,
    fontWeight: 400,
    color: theme.textColor,
    background: element.style?.cellBg ?? theme.surface,
  };
  const selectedStyle: CSSProperties = { boxShadow: "inset 0 0 0 2px var(--accent, #2f7cf6)" };

  return (
    <div className="slides-table-overlay" role="dialog" aria-modal="true" aria-label="表格编辑器">
      <div className="slides-table-editor" data-testid="slide-table-editor">
        <header className="slides-table-editor-head">
          <strong>编辑表格</strong>
          <span className="office-hint">
            {data.rows.length} 行 × {columns} 列 · Tab 移动单元格 · Enter 换行 · Ctrl+Enter 新增行 · 点击/Shift+点击选择合并区域
          </span>
          <button type="button" className="office-btn ghost icon" title="关闭表格编辑器" aria-label="关闭表格编辑器" onClick={onClose}>
            ✕
          </button>
        </header>
        <div className="slides-table-editor-toolbar">
          <button
            type="button"
            className="office-btn ghost"
            data-testid="slide-table-add-row"
            title="在末尾新增一行"
            onClick={() => {
              apply(insertTableRow(data));
              focusCell({ row: data.rows.length, column: 0 });
            }}
          >
            ＋ 行
          </button>
          <button
            type="button"
            className="office-btn ghost"
            data-testid="slide-table-add-col"
            title="在末尾新增一列"
            onClick={() => apply(insertTableColumn(data))}
          >
            ＋ 列
          </button>
          <label className="slides-table-header-toggle">
            <input
              type="checkbox"
              data-testid="slide-table-header"
              checked={data.header}
              onChange={() => apply(toggleTableHeader(data))}
            />
            首行表头
          </label>
          <button
            type="button"
            className="office-btn ghost"
            data-testid="slide-table-merge"
            title="合并选中的单元格区域（先点击一个格子，Shift+点击对角格子）"
            disabled={!canMerge}
            onClick={() => {
              if (!selection) return;
              apply(mergeSelection(data, selection.anchor, selection.focus));
            }}
          >
            ⛶ 合并选区
          </button>
          <button
            type="button"
            className="office-btn ghost"
            data-testid="slide-table-unmerge"
            title="取消选区内的合并单元格"
            disabled={!canUnmerge}
            onClick={() => {
              if (!selection) return;
              apply(unmergeSelection(data, selection.anchor, selection.focus));
              setSelection(null);
            }}
          >
            ⿴ 取消合并
          </button>
          <span className="office-hint" data-testid="slide-table-merge-summary">
            {tableMergeSummary(data)}
          </span>
        </div>
        <div className="slides-table-editor-scroll">
          <table className="slides-table-editor-grid">
            <tbody>
              {grid.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => {
                    if (!cell) return null;
                    return (
                      <td
                        key={cellIndex}
                        rowSpan={cell.rowspan > 1 ? cell.rowspan : undefined}
                        colSpan={cell.colspan > 1 ? cell.colspan : undefined}
                        style={{ padding: 0 }}
                        onClick={(event) => selectCell(cell.row, cell.column, event.shiftKey)}
                      >
                        <EditableCell
                          value={cell.text}
                          testId={`slide-table-cell-${cell.row}-${cell.column}`}
                          style={{
                            ...(cell.header ? headerCellStyle : bodyCellStyle),
                            ...(isSelected(cell.row, cell.column) ? selectedStyle : {}),
                          }}
                          register={(node) => {
                            if (node) cellNodes.current.set(cellKey(cell.row, cell.column), node);
                            else cellNodes.current.delete(cellKey(cell.row, cell.column));
                          }}
                          onInput={(value) => apply(setTableCell(data, cell.row, cell.column, value.slice(0, MAX_TABLE_CELL)))}
                          onKeyDown={(event) => handleCellKeyDown(event, cell.row, cell.column)}
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="office-hint slides-table-editor-hint">
          提示：点击一个单元格后 Shift+点击对角单元格可框选区域并「合并选区」；新增 / 删除行列、列宽、对齐与单元格底色在右侧属性面板「表格」区调整。
        </p>
      </div>
    </div>
  );
}
