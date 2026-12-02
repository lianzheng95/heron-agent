import { useEffect, useMemo, useRef, useState } from "react";

export interface CommandItem {
  id: string;
  label: string;
  hint?: string;
  group: string;
  keywords?: string;
  action: () => void;
}

/**
 * Keyboard-first Command Palette (`⌘K` / `Ctrl+K`) for rapid jumping across
 * Chat, Monitors, Plugins (46+), Inbox, Results, Self-Evolution, Ops, and Theme.
 */
export function CommandPalette({
  open,
  items,
  onClose,
}: {
  open: boolean;
  items: CommandItem[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const hay = `${item.label} ${item.hint ?? ""} ${item.group} ${item.keywords ?? ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [items, query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setCursor(0);
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    setCursor(0);
  }, [query]);

  if (!open) return null;

  const activeCursor = filtered.length ? Math.min(cursor, filtered.length - 1) : 0;

  const runSelected = (index: number) => {
    const chosen = filtered[index];
    if (!chosen) return;
    onClose();
    chosen.action();
  };

  return (
    <div className="cmdk-backdrop" role="dialog" aria-modal="true" aria-label="快捷命令面板" onClick={onClose}>
      <div className="cmdk-card" onClick={(event) => event.stopPropagation()}>
        <div className="cmdk-head">
          <span className="cmdk-icon" aria-hidden="true">⌘</span>
          <input
            ref={inputRef}
            className="cmdk-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                onClose();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                setCursor((c) => (filtered.length ? (Math.min(c, filtered.length - 1) + 1) % filtered.length : 0));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setCursor((c) => (filtered.length ? (Math.min(c, filtered.length - 1) - 1 + filtered.length) % filtered.length : 0));
              } else if (event.key === "Enter") {
                event.preventDefault();
                runSelected(activeCursor);
              }
            }}
            placeholder="跳转视图、关注任务或快捷操作…"
          />
          <kbd className="cmdk-kbd">ESC</kbd>
        </div>
        <div className="cmdk-list">
          {filtered.length === 0 ? (
            <div className="cmdk-empty">没有匹配的操作</div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                className={`cmdk-item ${idx === activeCursor ? "active" : ""}`}
                onMouseEnter={() => setCursor(idx)}
                onClick={() => runSelected(idx)}
              >
                <span className="cmdk-item-group">{item.group}</span>
                <span className="cmdk-item-label">{item.label}</span>
                {item.hint && <span className="cmdk-item-hint">{item.hint}</span>}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
