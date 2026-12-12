/**
 * 在线表格 — 底部工作表标签栏 + 状态栏。
 *
 * 切换 / 新增 / 双击重命名 / 右键菜单（重命名、冻结、删除）；右侧状态栏显示
 * 保存状态与选中区域的求和 / 平均 / 计数。
 */
import { useEffect, useRef } from "react";
import type { SheetTab } from "./types";
import { hiddenSheetList, visibleSheetList } from "./utils";

export interface SheetTabsProps {
  sheets: SheetTab[];
  activeId: string;
  renamingId: string | null;
  renameDraft: string;
  statusText: string;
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
}

export function SheetTabs(props: SheetTabsProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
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
          return (
            <div key={sheet.id} className="sh-tab-wrap">
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className={`sh-tab ${active ? "active" : ""}`}
                data-testid="sheet-tab"
                data-sheet-id={sheet.id}
                title={`${sheet.name}（双击重命名，右键更多）`}
                onClick={() => props.onSwitch(sheet.id)}
                onDoubleClick={() => props.onRenameStart(sheet.id)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  props.onContextMenu(sheet.id, event.clientX, event.clientY);
                }}
              >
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
        <span className="sh-status-stats" title="选中区域的统计">
          {props.statusText}
        </span>
      </div>
    </div>
  );
}
