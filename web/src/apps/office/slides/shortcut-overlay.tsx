/**
 * 快捷键总览弹层（Batch 16）——编辑器与放映共用的无障碍弹窗。
 *
 * - `?` 打开（编辑器 / 放映），Esc 关闭；
 * - 打开后焦点进入弹层，**Tab / Shift+Tab 在弹层控件内循环**（`focusTrapIndex`）；
 * - 关闭后由父组件把焦点还给触发按钮（编辑器「⌨ 快捷键」/ 放映 HUD）；
 * - 内容来自 `shortcuts.ts`（放映 + 编辑快捷键合并清单），带 `role="dialog"`、
 *   `aria-modal="true"` 与标题，屏幕阅读器可完整朗读。
 */
import { useEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { FOCUSABLE_SELECTOR, focusTrapIndex } from "./a11y";
import { SHORTCUT_GROUPS, SHORTCUT_OVERLAY_HINT, SHORTCUT_OVERLAY_TITLE } from "./shortcuts";

export interface ShortcutOverlayProps {
  /** 关闭弹层；父组件负责把焦点还给触发入口。 */
  onClose: () => void;
  /** 打开时是否自动把焦点移入弹层（默认 true）。 */
  autoFocus?: boolean;
}

/** 取容器内当前可见、可聚焦的控件（disabled / `tabindex=-1` 已由选择器排除）。 */
function focusableControls(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (node) => node.offsetParent !== null || node === document.activeElement,
  );
}

export function ShortcutOverlay({ onClose, autoFocus = true }: ShortcutOverlayProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!autoFocus) return;
    const frame = requestAnimationFrame(() => {
      panelRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [autoFocus]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const controls = focusableControls(panelRef.current);
    if (!controls.length) {
      event.preventDefault();
      panelRef.current?.focus({ preventScroll: true });
      return;
    }
    event.preventDefault();
    const current = document.activeElement instanceof HTMLElement ? controls.indexOf(document.activeElement) : -1;
    const next = focusTrapIndex(current, controls.length, event.shiftKey);
    controls[next]?.focus({ preventScroll: true });
  };

  const onBackdropMouseDown = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget) onClose();
  };

  const overlay = (
    <div className="slides-shortcuts-backdrop" onMouseDown={onBackdropMouseDown}>
      <div
        className="slides-shortcuts-overlay"
        data-testid="slides-shortcuts-overlay"
        role="dialog"
        aria-modal="true"
        aria-label={SHORTCUT_OVERLAY_TITLE}
        tabIndex={-1}
        ref={panelRef}
        onKeyDown={onKeyDown}
      >
        <header className="slides-shortcuts-head">
          <div>
            <h2 id="slides-shortcuts-title">{SHORTCUT_OVERLAY_TITLE}</h2>
            <p className="office-hint">{SHORTCUT_OVERLAY_HINT}</p>
          </div>
          <button
            type="button"
            className="office-btn ghost icon"
            data-testid="slides-shortcuts-close"
            aria-label="关闭快捷键总览"
            title="关闭快捷键总览（Esc）"
            onClick={onClose}
          >
            ✕
          </button>
        </header>
        <div className="slides-shortcuts-groups" data-testid="slides-shortcuts-groups">
          {SHORTCUT_GROUPS.map((group) => (
            <section
              key={group.title}
              className="slides-shortcuts-group"
              data-testid="slides-shortcuts-group"
              data-scope={group.items[0]?.scope ?? "editor"}
            >
              <h3>{group.title}</h3>
              <dl className="slides-shortcuts-list">
                {group.items.map((item) => (
                  <div key={`${group.title}-${item.keys}-${item.label}`} className="slides-shortcuts-row" data-scope={item.scope}>
                    <dt>
                      <kbd className="slides-shortcuts-key">{item.keys}</kbd>
                    </dt>
                    <dd>{item.label}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
  return typeof document === "undefined" ? null : createPortal(overlay, document.body);
}
