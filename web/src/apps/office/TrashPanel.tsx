/**
 * 跨应用回收站面板（Batch 11，v0.26.0）。
 *
 * 套件顶部新增「回收站」入口后渲染本组件：合并三个应用的回收站条目，支持
 * 应用筛选 tabs、多选、批量恢复与批量彻底删除（二次中文确认）、加载更多与空态。
 * 排序/过滤/选择逻辑放在纯函数模块 `trash.ts`，这里只负责状态与请求编排。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deleteOfficeTrash, listOfficeTrash, restoreOfficeTrash, type OfficeTrashRef } from "./api";
import {
  TRASH_APP_META,
  TRASH_PAGE_SIZE,
  describeTrashFailures,
  filterTrashItems,
  formatTrashedAt,
  mergeTrashPages,
  selectedTrashItems,
  sortTrashItems,
  summarizeTrashCounts,
  toggleTrashSelection,
  trashFilterLabel,
  trashItemKey,
  trashItemMetaText,
  trashItemsForKeys,
  type TrashFilter,
} from "./trash";
import type { OfficeNotify, OfficeTrashCounts, OfficeTrashItem } from "./types";
import { useFocusTrap } from "./office-a11y";

export interface TrashPanelProps {
  notify: OfficeNotify;
}

const EMPTY_COUNTS: OfficeTrashCounts = { docs: 0, sheets: 0, slides: 0 };

interface TrashPage {
  items: OfficeTrashItem[];
  total: number;
  counts: OfficeTrashCounts;
}

interface PendingDelete {
  refs: OfficeTrashRef[];
  titles: string[];
}

function countsOf(counts: OfficeTrashCounts | undefined): OfficeTrashCounts {
  return counts && typeof counts.docs === "number" ? counts : EMPTY_COUNTS;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}

async function fetchTrash(filter: TrashFilter, offset: number): Promise<TrashPage> {
  const body = await listOfficeTrash({
    ...(filter === "all" ? {} : { app: filter }),
    limit: TRASH_PAGE_SIZE,
    offset,
  });
  const total = Number(body.total);
  return {
    items: sortTrashItems(Array.isArray(body.items) ? body.items : []),
    total: Number.isFinite(total) && total > 0 ? total : 0,
    counts: countsOf(body.counts),
  };
}

function countForFilter(counts: OfficeTrashCounts, filter: TrashFilter): number {
  return filter === "all" ? counts.docs + counts.sheets + counts.slides : counts[filter];
}

export function TrashPanel({ notify }: TrashPanelProps) {
  const [filter, setFilter] = useState<TrashFilter>("all");
  const [items, setItems] = useState<OfficeTrashItem[]>([]);
  const [counts, setCounts] = useState<OfficeTrashCounts>(EMPTY_COUNTS);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  /** Batch 16：彻底删除确认弹层的焦点管理（默认聚焦「取消」、Esc 关闭、关闭后焦点返回）。 */
  const confirmRef = useRef<HTMLDivElement | null>(null);
  const confirmCancelRef = useRef<HTMLButtonElement | null>(null);
  const confirmTriggerRef = useRef<HTMLElement | null>(null);
  /** 每次请求自增；旧请求回来时发现票号过期就丢弃，避免筛选切换时旧数据覆盖新数据。 */
  const requestSeq = useRef(0);

  const rememberConfirmTrigger = useCallback(() => {
    if (typeof document === "undefined") return;
    const activeElement = document.activeElement;
    if (typeof HTMLElement !== "undefined" && activeElement instanceof HTMLElement) {
      confirmTriggerRef.current = activeElement;
    }
  }, []);

  const refresh = useCallback(async () => {
    const ticket = ++requestSeq.current;
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    try {
      const page = await fetchTrash(filter, 0);
      if (ticket !== requestSeq.current) return;
      setItems(page.items);
      setTotal(page.total);
      setCounts(page.counts);
      setSelection(new Set());
    } catch (loadError) {
      if (ticket !== requestSeq.current) return;
      setError(errorMessage(loadError, "读取回收站失败，请稍后重试"));
    } finally {
      if (ticket === requestSeq.current) setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadMore = useCallback(async () => {
    if (loading || loadingMore || items.length >= total) return;
    const ticket = ++requestSeq.current;
    setLoadingMore(true);
    try {
      const page = await fetchTrash(filter, items.length);
      if (ticket !== requestSeq.current) return;
      setItems((previous) => mergeTrashPages(previous, page.items));
      setTotal(page.total);
      setCounts(page.counts);
    } catch (loadError) {
      if (ticket === requestSeq.current) {
        notify(`加载更多失败：${errorMessage(loadError, "请稍后重试")}`, "error");
      }
    } finally {
      setLoadingMore(false);
    }
  }, [filter, items.length, loading, loadingMore, notify, total]);

  const pageKeys = useMemo(() => items.map((item) => trashItemKey(item)), [items]);
  const allSelected = pageKeys.length > 0 && pageKeys.every((key) => selection.has(key));
  const selectedItems = useMemo(() => selectedTrashItems(items, selection), [items, selection]);
  const selectedCount = selectedItems.length;
  const visibleItems = useMemo(() => filterTrashItems(items, filter), [items, filter]);
  const hasMore = items.length < total;

  const restoreRefs = useCallback(
    async (refs: OfficeTrashRef[]) => {
      if (!refs.length || busy) return;
      setBusy(true);
      try {
        const result = await restoreOfficeTrash(refs);
        const restored = Number(result.restored) || 0;
        const failed = Array.isArray(result.failed) ? result.failed : [];
        const message = failed.length
          ? `恢复完成：成功 ${restored} 项，失败 ${failed.length} 项（${describeTrashFailures(failed)}）`
          : `已从回收站恢复 ${restored} 项`;
        notify(message, failed.length && !restored ? "error" : "ok");
        await refresh();
      } catch (restoreError) {
        notify(`恢复失败：${errorMessage(restoreError, "请稍后重试")}`, "error");
      } finally {
        setBusy(false);
      }
    },
    [busy, notify, refresh],
  );

  const confirmDelete = useCallback(async () => {
    const pending = pendingDelete;
    if (!pending || !pending.refs.length || busy) return;
    setPendingDelete(null);
    setBusy(true);
    try {
      const result = await deleteOfficeTrash(pending.refs);
      const deleted = Number(result.deleted) || 0;
      const failed = Array.isArray(result.failed) ? result.failed : [];
      const message = failed.length
        ? `彻底删除完成：成功 ${deleted} 项，失败 ${failed.length} 项（${describeTrashFailures(failed)}）`
        : `已彻底删除 ${deleted} 项`;
      notify(message, failed.length && !deleted ? "error" : "ok");
      await refresh();
    } catch (deleteError) {
      notify(`彻底删除失败：${errorMessage(deleteError, "请稍后重试")}`, "error");
    } finally {
      setBusy(false);
    }
  }, [busy, notify, pendingDelete, refresh]);

  const requestDeleteSelected = useCallback(() => {
    if (!selectedItems.length || busy) return;
    rememberConfirmTrigger();
    setPendingDelete({
      refs: trashItemsForKeys(items, selection),
      titles: selectedItems.map((item) => item.title),
    });
  }, [busy, items, rememberConfirmTrigger, selection, selectedItems]);

  const requestDeleteOne = useCallback(
    (item: OfficeTrashItem) => {
      if (busy) return;
      rememberConfirmTrigger();
      setPendingDelete({ refs: [{ app: item.app, id: item.id }], titles: [item.title] });
    },
    [busy, rememberConfirmTrigger],
  );

  // 共享焦点陷阱：打开时聚焦「取消」（危险操作默认不落在「彻底删除」），
  // Tab 在弹层内循环，Esc 关闭，关闭后焦点回到触发按钮。
  useFocusTrap({
    active: pendingDelete !== null,
    rootRef: confirmRef,
    initialFocusRef: confirmCancelRef,
    triggerRef: confirmTriggerRef,
    onEscape: () => {
      if (!busy) setPendingDelete(null);
    },
  });

  const emptyHint =
    filter === "all"
      ? "移入回收站的文档、表格与演示会出现在这里，可随时恢复。"
      : `回收站里没有${trashFilterLabel(filter)}；切换到「全部」看看其他应用。`;

  return (
    <section className="office-page office-trash-panel" aria-label="跨应用回收站" data-testid="office-trash-panel">
      <header className="office-page-head">
        <div className="office-page-title">
          <h1>回收站</h1>
          <small data-testid="office-trash-summary">{summarizeTrashCounts(counts)}</small>
        </div>
        <div className="office-page-actions office-trash-actions">
          <button
            type="button"
            className="office-btn"
            data-testid="office-trash-restore"
            disabled={!selectedCount || busy}
            title="恢复选中的内容（放回对应应用）"
            onClick={() => void restoreRefs(trashItemsForKeys(items, selection))}
          >
            ↩ 恢复{selectedCount ? ` ${selectedCount}` : ""}
          </button>
          <button
            type="button"
            className="office-btn danger"
            data-testid="office-trash-delete"
            disabled={!selectedCount || busy}
            title="彻底删除选中的内容（不可恢复）"
            onClick={requestDeleteSelected}
          >
            ✕ 彻底删除{selectedCount ? ` ${selectedCount}` : ""}
          </button>
        </div>
      </header>

      <div className="office-toolbar office-trash-bar">
        {TRASH_APP_META.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={`office-chip office-trash-filter ${filter === entry.id ? "active" : ""}`}
            data-testid={`office-trash-filter-${entry.id}`}
            onClick={() => setFilter(entry.id)}
            title={`只看${entry.label}`}
          >
            <span aria-hidden>{entry.icon}</span>
            {entry.label}
            <span className="office-trash-filter-count">{countForFilter(counts, entry.id)}</span>
          </button>
        ))}
        <span className="office-toolbar-spacer" />
        <label className="office-trash-selectall" title="选中当前列表中的全部条目">
          <input
            type="checkbox"
            className="office-trash-check"
            data-testid="office-trash-select-all"
            checked={allSelected}
            disabled={!items.length || busy}
            onChange={() => setSelection(allSelected ? new Set() : new Set(pageKeys))}
          />
          全选本页
        </label>
        {selectedCount > 0 && (
          <span className="office-chip active" data-testid="office-trash-selection-count">
            已选 {selectedCount} 项
          </span>
        )}
      </div>

      <div className="office-page-body office-trash-body">
        {loading ? (
          <div className="office-loading" role="status" data-testid="office-trash-loading">
            <span className="office-spinner" aria-hidden />
            正在读取回收站…
          </div>
        ) : error ? (
          <div className="office-empty office-trash-error" role="alert" data-testid="office-trash-error">
            <span className="office-empty-icon">⚠️</span>
            <strong>回收站加载失败</strong>
            <p>{error}</p>
            <button type="button" className="office-btn" data-testid="office-trash-retry" onClick={() => void refresh()}>
              重试
            </button>
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="office-empty office-trash-empty" data-testid="office-trash-empty">
            <span className="office-empty-icon">🗑️</span>
            <strong>{filter === "all" ? "回收站是空的" : `没有${trashFilterLabel(filter)}的回收站内容`}</strong>
            <p>{emptyHint}</p>
          </div>
        ) : (
          <>
            <div className="office-trash-list" role="list">
              {visibleItems.map((item) => {
                const key = trashItemKey(item);
                const metaText = trashItemMetaText(item);
                return (
                  <div
                    key={key}
                    className={`office-trash-row ${selection.has(key) ? "selected" : ""}`}
                    role="listitem"
                    data-testid="office-trash-row"
                    data-app={item.app}
                    data-id={item.id}
                    onClick={() => setSelection((previous) => toggleTrashSelection(previous, key))}
                  >
                    <input
                      type="checkbox"
                      className="office-trash-check"
                      data-testid="office-trash-check"
                      aria-label={`选择《${item.title}》`}
                      checked={selection.has(key)}
                      onClick={(event) => event.stopPropagation()}
                      onChange={(event) =>
                        setSelection((previous) => toggleTrashSelection(previous, key, event.target.checked))
                      }
                    />
                    <span className="office-trash-icon" aria-hidden>
                      {item.icon}
                    </span>
                    <span className="office-trash-main">
                      <span className="office-trash-title">{item.title}</span>
                      <span className="office-trash-preview">{item.preview || "（无预览内容）"}</span>
                    </span>
                    <span className={`office-trash-badge ${item.app}`} data-testid="office-trash-badge">
                      {trashFilterLabel(item.app)}
                    </span>
                    {metaText ? <span className="office-trash-size">{metaText}</span> : null}
                    <span className="office-trash-time" title={item.trashedAt} data-testid="office-trash-time">
                      删除于 {formatTrashedAt(item.trashedAt)}
                    </span>
                    <span className="office-trash-ops" onClick={(event) => event.stopPropagation()}>
                      <button
                        type="button"
                        className="office-btn ghost office-trash-op"
                        data-testid="office-trash-row-restore"
                        disabled={busy}
                        onClick={() => void restoreRefs([{ app: item.app, id: item.id }])}
                      >
                        恢复
                      </button>
                      <button
                        type="button"
                        className="office-btn ghost danger office-trash-op"
                        data-testid="office-trash-row-delete"
                        disabled={busy}
                        onClick={() => requestDeleteOne(item)}
                      >
                        彻底删除
                      </button>
                    </span>
                  </div>
                );
              })}
            </div>
            {hasMore ? (
              <div className="office-trash-more">
                <button
                  type="button"
                  className="office-btn"
                  data-testid="office-trash-load-more"
                  disabled={loadingMore || busy}
                  onClick={() => void loadMore()}
                >
                  {loadingMore ? "加载中…" : `加载更多（已显示 ${items.length} / ${total}）`}
                </button>
              </div>
            ) : (
              <div className="office-trash-end">已显示全部 {total} 项</div>
            )}
          </>
        )}
      </div>

      {pendingDelete && (
        <div
          className="office-modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busy) setPendingDelete(null);
          }}
        >
          <div
            ref={confirmRef}
            className="office-modal office-trash-confirm"
            role="dialog"
            aria-modal="true"
            aria-labelledby="office-trash-confirm-title"
            aria-describedby="office-trash-confirm-desc"
            data-testid="office-trash-confirm"
            tabIndex={-1}
          >
            <div className="office-modal-head">
              <strong id="office-trash-confirm-title">彻底删除 {pendingDelete.refs.length} 项内容</strong>
              <button
                type="button"
                className="office-btn ghost icon"
                aria-label="关闭彻底删除确认"
                title="关闭（Esc）"
                disabled={busy}
                onClick={() => setPendingDelete(null)}
              >
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <p id="office-trash-confirm-desc" className="office-trash-confirm-text">
                彻底删除后无法恢复，确定要删除以下内容吗？
              </p>
              <ul className="office-trash-confirm-list" aria-label="待删除内容">
                {pendingDelete.titles.slice(0, 5).map((title, index) => (
                  <li key={`${index}-${title}`}>《{title}》</li>
                ))}
                {pendingDelete.titles.length > 5 ? <li>…等 {pendingDelete.titles.length} 项</li> : null}
              </ul>
            </div>
            <div className="office-modal-foot">
              {/* 危险操作默认焦点落在「取消」，避免一次 Enter 误删；Tab 陷阱由 useFocusTrap 负责。 */}
              <button
                ref={confirmCancelRef}
                type="button"
                className="office-btn"
                data-testid="office-trash-confirm-cancel"
                disabled={busy}
                onClick={() => setPendingDelete(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="office-btn danger"
                data-testid="office-trash-confirm-delete"
                disabled={busy}
                onClick={() => void confirmDelete()}
              >
                {busy ? "删除中…" : "彻底删除"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
