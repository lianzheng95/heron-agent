/**
 * 在线表格 — 底部工作表标签栏 + 状态栏（支持标签主题色条、拖拽排序、多维实时统计胶囊一键复制）。
 */
import { useEffect, useRef, useState } from "react";
import type { SheetTab } from "./types";
import { hiddenSheetList, visibleSheetList } from "./utils";

export interface SheetStatusMetric {
  label: string;
  value: string;
  raw?: string;
}

export interface SheetTabsProps {
  sheets: SheetTab[];
  activeId: string;
  renamingId: string | null;
  renameDraft: string;
  statusText: string;
  statusMetrics?: SheetStatusMetric[];
  onCopyMetric?: (metric: SheetStatusMetric) => void;
  saveText: string;
  /** 服务端乐观并发 revision（显示在状态栏，方便排查冲突）。 */
  revision?: number;
  /** Batch 5：打开「显示隐藏工作表」管理弹层。 */
  onOpenHidden?: () => void;
  onSwitch: (id: string) => void;
  onAdd: () => void;
  onRenameStart: (id: string) => void;
  onRenameDraft: (value: string) => void;
  onRenameCommit: (id: string) => void;
  onRenameCancel: () => void;
  onContextMenu: (id: string, x: number, y: number) => void;
  /** v1.0.5：工作表拖拽调整顺序（targetIndex 为在全部 sheets 中的 0-based 目标索引）。 */
  onReorder?: (sheetId: string, targetIndex: number) => void;
}

export function SheetTabs(props: SheetTabsProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  useEffect(() => {
    if (props.renamingId) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [props.renamingId]);
  // Batch 5：隐藏工作表不出现在标签栏（通过「显示隐藏工作表」菜单恢复）。
  const visibleSheets = visibleSheetList(props.sheets);
  const hiddenCount = hiddenSheetList(props.sheets).length;

  return (
    <div className="sh-tabs-bar">
      <div className="sh-tabs" role="tablist" aria-label="工作表">
        {visibleSheets.map((sheet) => {
          const active = sheet.id === props.activeId;
          const isDragOver = dragOverId === sheet.id && draggingId && draggingId !== sheet.id;
          return (
            <div
              key={sheet.id}
              className={`sh-tab-wrap ${isDragOver ? "drag-over" : ""}`}
              draggable={Boolean(props.onReorder && props.renamingId !== sheet.id && visibleSheets.length > 1)}
              onDragStart={(event) => {
                setDraggingId(sheet.id);
                event.dataTransfer.effectAllowed = "move";
                try {
                  event.dataTransfer.setData("text/plain", sheet.id);
                } catch {
                  // ignore
                }
              }}
              onDragOver={(event) => {
                if (!draggingId || draggingId === sheet.id) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                if (dragOverId !== sheet.id) setDragOverId(sheet.id);
              }}
              onDragLeave={() => {
                if (dragOverId === sheet.id) setDragOverId(null);
              }}
              onDrop={(event) => {
                event.preventDefault();
                const sourceId = draggingId;
                setDraggingId(null);
                setDragOverId(null);
                if (!sourceId || sourceId === sheet.id || !props.onReorder) return;
                const targetIndex = props.sheets.findIndex((entry) => entry.id === sheet.id);
                if (targetIndex >= 0) props.onReorder(sourceId, targetIndex);
              }}
              onDragEnd={() => {
                setDraggingId(null);
                setDragOverId(null);
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className={`sh-tab ${active ? "active" : ""} ${sheet.tabColor ? "has-color" : ""}`}
                data-testid="sheet-tab"
                data-sheet-id={sheet.id}
                data-tab-color={sheet.tabColor}
                style={sheet.tabColor ? ({ "--sh-tab-color": sheet.tabColor } as React.CSSProperties) : undefined}
                title={`${sheet.name}（双击重命名，拖拽排序，右键标签颜色与更多）`}
                onClick={() => props.onSwitch(sheet.id)}
                onDoubleClick={() => props.onRenameStart(sheet.id)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  props.onContextMenu(sheet.id, event.clientX, event.clientY);
                }}
              >
                {sheet.tabColor && <span className="sh-tab-color-bar" style={{ background: sheet.tabColor }} aria-hidden />}
                {props.renamingId === sheet.id ? (
                  <input
                    ref={inputRef}
                    className="sh-tab-rename"
                    value={props.renameDraft}
                    maxLength={60}
                    aria-label="工作表名称"
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => props.onRenameDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        props.onRenameCommit(sheet.id);
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        props.onRenameCancel();
                      }
                    }}
                    onBlur={() => props.onRenameCommit(sheet.id)}
                  />
                ) : (
                  sheet.name
                )}
              </button>
            </div>
          );
        })}
        <button
          type="button"
          className="sh-tab-add"
          data-testid="sheets-add-tab"
          title="新增工作表"
          aria-label="新增工作表"
          onClick={props.onAdd}
        >
          ＋
        </button>
        <button
          type="button"
          className={`sh-tab-hidden ${hiddenCount ? "has-hidden" : ""}`}
          data-testid="sheets-hidden-menu"
          title={hiddenCount ? `${hiddenCount} 个隐藏工作表` : "显示隐藏工作表"}
          aria-label="显示隐藏工作表"
          onClick={props.onOpenHidden}
        >
          {hiddenCount ? `隐藏 ${hiddenCount}` : "隐藏表"}
        </button>
      </div>
      <div className="sh-status">
        <span className="sh-status-save" data-testid="sheets-save-state" title="自动保存状态">
          {props.saveText}
        </span>
        <span
          className="sh-status-revision"
          data-testid="sheets-revision"
          title="当前服务端版本（乐观并发 revision）"
        >
          rev {props.revision ?? 1}
        </span>
        {props.statusMetrics && props.statusMetrics.length > 0 ? (
          <div className="sh-status-stats sh-status-pills" data-testid="sheets-status-metrics" title="点击任意统计项可复制数值">
            {props.statusMetrics.map((metric) => (
              <button
                key={metric.label}
                type="button"
                className="sh-status-pill"
                title={`点击复制${metric.label}：${metric.raw ?? metric.value}`}
                onClick={() => props.onCopyMetric?.(metric)}
              >
                <span className="sh-status-pill-label">{metric.label}</span>
                <strong className="sh-status-pill-val">{metric.value}</strong>
              </button>
            ))}
          </div>
        ) : (
          <span className="sh-status-stats" title="选中区域的统计">
            {props.statusText}
          </span>
        )}
      </div>
    </div>
  );
}
