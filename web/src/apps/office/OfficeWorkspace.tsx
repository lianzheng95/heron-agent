/**
 * Heron Office suite shell.
 *
 * Owns the three-tab chrome (文档 / 表格 / 演示), URL-driven item selection and
 * the toast channel. Each app is lazy-loaded, so opening the chat never pays
 * for a spreadsheet or a slide canvas; and each app folder only has to export
 * `OfficeHome` + `OfficeEditor` (see `surface.ts`).
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, LazyExoticComponent } from "react";
import {
  getOfficeCapabilities,
  getOfficeOverviewDigest,
  importWorkbenchArtifact,
  listImportableWorkbenchArtifacts,
  type OfficeOverviewDigest,
  type WorkbenchArtifactView,
} from "./api";
import type { OfficeAppCapability, OfficeAppId, OfficeItemSummary, OfficeNotify } from "./types";
import type { OfficeEditorProps, OfficeHomeProps } from "./surface";
import { shortcutGroupsFor, shouldIgnoreShortcutTarget, useFocusTrap, type ShortcutTargetLike } from "./office-a11y";
import "./office.css";

export interface OfficeWorkspaceProps {
  app: OfficeAppId;
  itemId?: string;
  onNavigate: (app: OfficeAppId, itemId?: string) => void;
}

interface Surface {
  Home: LazyExoticComponent<ComponentType<OfficeHomeProps>>;
  Editor: LazyExoticComponent<ComponentType<OfficeEditorProps>>;
}

/** Static fallback metadata so the shell renders instantly, then live capabilities take over. */
const FALLBACK_APPS: OfficeAppCapability[] = [
  {
    id: "docs",
    label: "在线文档",
    shortLabel: "文档",
    icon: "📄",
    description: "像飞书文档一样写作",
    accent: "#3370ff",
    pluginId: "office_docs",
    api: [],
    tools: [],
  },
  {
    id: "sheets",
    label: "在线表格",
    shortLabel: "表格",
    icon: "📊",
    description: "多工作表、公式与图表",
    accent: "#00b96b",
    pluginId: "office_sheets",
    api: [],
    tools: [],
  },
  {
    id: "slides",
    label: "在线演示",
    shortLabel: "演示",
    icon: "🖼️",
    description: "版式化幻灯片与放映",
    accent: "#f5733a",
    pluginId: "office_slides",
    api: [],
    tools: [],
  },
];

const SURFACES: Record<OfficeAppId, Surface> = {
  docs: {
    Home: lazy(() => import("./docs/index").then((mod) => ({ default: mod.OfficeHome }))),
    Editor: lazy(() => import("./docs/index").then((mod) => ({ default: mod.OfficeEditor }))),
  },
  sheets: {
    Home: lazy(() => import("./sheets/index").then((mod) => ({ default: mod.OfficeHome }))),
    Editor: lazy(() => import("./sheets/index").then((mod) => ({ default: mod.OfficeEditor }))),
  },
  slides: {
    Home: lazy(() => import("./slides/index").then((mod) => ({ default: mod.OfficeHome }))),
    Editor: lazy(() => import("./slides/index").then((mod) => ({ default: mod.OfficeEditor }))),
  },
};

/** 跨应用回收站：三个应用共用一份数据，因此不是 app tab，而是套件级入口。 */
const TrashPanel = lazy(() => import("./TrashPanel").then((mod) => ({ default: mod.TrashPanel })));

interface Toast {
  id: number;
  message: string;
  kind: "ok" | "error";
}

export function OfficeWorkspace({ app, itemId, onNavigate }: OfficeWorkspaceProps) {
  const [capabilities, setCapabilities] = useState<OfficeAppCapability[] | null>(null);
  const [sharedToolCount, setSharedToolCount] = useState(0);
  const [digest, setDigest] = useState<OfficeOverviewDigest>({ recent: [], starred: [] });
  const [importOpen, setImportOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  /** 顶栏「⋯」：快捷键 / 工作台导入 / Agent 工具说明收进这里，保持标签条干净。 */
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [artifacts, setArtifacts] = useState<WorkbenchArtifactView[] | null>(null);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  /** Batch 16：全局快捷键总览（`?` 或顶栏「⌨ 快捷键」打开）。 */
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** Batch 16：aria-live 播报内容；视觉 toast 对读屏隐藏，统一由这里播报。 */
  const [liveMessage, setLiveMessage] = useState<{ id: number; message: string } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastSeq = useRef(0);
  const mounted = useRef(true);
  /** skip link 的目标：套件内容区（`tabIndex=-1` 才能被程序化聚焦）。 */
  const mainRef = useRef<HTMLDivElement | null>(null);
  const shortcutsOverlayRef = useRef<HTMLDivElement | null>(null);
  const shortcutsCloseRef = useRef<HTMLButtonElement | null>(null);
  /** 快捷键总览打开前的焦点元素；关闭后 focus 还给它（Batch 16 焦点返回）。 */
  const shortcutsTriggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    getOfficeCapabilities()
      .then((body) => {
        if (cancelled) return;
        if (Array.isArray(body.apps) && body.apps.length) setCapabilities(body.apps);
        if (Array.isArray(body.sharedTools)) setSharedToolCount(body.sharedTools.length);
      })
      .catch(() => {
        // The shell stays usable with static metadata if the API is briefly down.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 深链或切到某个应用时退出套件级回收站（点顶部 tab 时也会显式关闭）。
  useEffect(() => {
    setTrashOpen(false);
  }, [app, itemId]);

  // 「⋯」菜单：点外面或按 Esc 关闭；切换应用/条目时也收起。
  useEffect(() => {
    if (!overflowOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".office-tabs-meta")) return;
      setOverflowOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOverflowOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [overflowOpen]);

  useEffect(() => {
    setOverflowOpen(false);
  }, [app, itemId]);

  // 办公首页聚合（Batch 12）：回到套件首页时刷新跨应用「最近打开 / 收藏」。
  // 聚合区只是增强信息：读取失败时静默隐藏，不影响各应用自己的首页。
  useEffect(() => {
    if (trashOpen || itemId) return;
    let cancelled = false;
    getOfficeOverviewDigest()
      .then((body) => {
        if (!cancelled) setDigest(body);
      })
      .catch(() => {
        // ignore: the suite home still works without the digest strip
      });
    return () => {
      cancelled = true;
    };
  }, [itemId, trashOpen]);

  const apps = capabilities ?? FALLBACK_APPS;
  const active = useMemo(() => apps.find((entry) => entry.id === app) ?? apps[0], [apps, app]);
  const totalTools = useMemo(
    () => apps.reduce((sum, entry) => sum + entry.tools.length, 0) + sharedToolCount,
    [apps, sharedToolCount],
  );

  // 「最近打开 / 收藏」聚合浏览器：用已有 CSS 类与 token，避免为一条横栏新增样式。
  const appShortLabel = (id: OfficeAppId): string => apps.find((entry) => entry.id === id)?.shortLabel ?? id;
  const appIcon = (id: OfficeAppId): string => apps.find((entry) => entry.id === id)?.icon ?? "📄";
  const renderDigestChip = (item: OfficeItemSummary) => (
    <button
      key={`${item.app}:${item.id}`}
      type="button"
      className="office-chip"
      data-testid="office-overview-item"
      title={`打开${appShortLabel(item.app)}「${item.title}」`}
      onClick={() => onNavigate(item.app, item.id)}
    >
      <span aria-hidden>{item.icon || appIcon(item.app)}</span> {item.title}
    </button>
  );

  const notify = useCallback<OfficeNotify>((message, kind = "ok") => {
    if (!mounted.current) return;
    toastSeq.current += 1;
    const id = toastSeq.current;
    setToast({ id, message, kind });
    // 视觉 toast 只负责展示；读屏统一听 office-live-region，避免重复播报。
    setLiveMessage({ id, message });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => {
      if (mounted.current) setToast(null);
    }, 3200);
  }, []);

  const openShortcuts = useCallback(() => {
    const activeElement = typeof document !== "undefined" ? document.activeElement : null;
    shortcutsTriggerRef.current =
      typeof HTMLElement !== "undefined" && activeElement instanceof HTMLElement ? activeElement : null;
    setShortcutsOpen(true);
  }, []);

  const closeShortcuts = useCallback(() => setShortcutsOpen(false), []);

  // Batch 16：全局 `?` 打开快捷键总览。用 window 捕获阶段拦截，避免文档编辑器等
  // 应用层再弹各自的快捷键面板；输入框 / textarea / contentEditable 内不拦截。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "?") {
        if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
        if (shortcutsOpen || importOpen) return;
        if (shouldIgnoreShortcutTarget(event.target as ShortcutTargetLike | null)) return;
        // 已有模态弹层（工作台导入 / 回收站彻底删除确认等）时不再叠加另一个 dialog。
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        event.preventDefault();
        event.stopPropagation();
        openShortcuts();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [importOpen, openShortcuts, shortcutsOpen]);

  // 公共焦点管理：焦点进入弹层、Tab 循环、Esc 关闭、关闭后返回触发元素。
  useFocusTrap({
    active: shortcutsOpen,
    rootRef: shortcutsOverlayRef,
    initialFocusRef: shortcutsCloseRef,
    triggerRef: shortcutsTriggerRef,
    onEscape: closeShortcuts,
  });

  const activeId = active.id as OfficeAppId;
  const Surface = SURFACES[activeId];

  const openImport = useCallback(() => {
    setImportOpen(true);
    setArtifacts(null);
    listImportableWorkbenchArtifacts()
      .then((rows) => setArtifacts(rows))
      .catch(() => {
        setArtifacts([]);
        notify("读取工作台产物失败，请稍后重试", "error");
      });
  }, [notify]);

  const runImport = useCallback(
    async (artifact: WorkbenchArtifactView) => {
      if (importingId) return;
      setImportingId(artifact.id);
      try {
        const result = await importWorkbenchArtifact(artifact.id, artifact.name);
        notify(`已把《${artifact.name}》导入为${result.app === "docs" ? "在线文档" : "在线表格"}`);
        setImportOpen(false);
        onNavigate(result.app, result.id);
      } catch (error) {
        notify(error instanceof Error ? error.message : "导入失败", "error");
      } finally {
        setImportingId(null);
      }
    },
    [importingId, notify, onNavigate],
  );

  return (
    <section className="office-shell" aria-label="Heron 办公套件">
      {/* Batch 16：键盘用户跳过顶部 tab / 工具条，直达套件内容区。 */}
      <a
        className="office-skip-link"
        data-testid="office-skip-link"
        href="#office-main"
        onClick={(event) => {
          event.preventDefault();
          const link = event.currentTarget;
          mainRef.current?.focus();
          // Drop the link's own focus immediately: the skip link is a keyboard-only
          // affordance and must never stay visible as a floating button after a click.
          link.blur();
        }}
      >
        跳到主内容
      </a>
      {/* 办公套件唯一的 aria-live 播报区：toast / 恢复 / 删除 / 保存失败都走这里。 */}
      <div
        className="office-live-region office-visually-hidden"
        data-testid="office-live-region"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {liveMessage ? <span key={liveMessage.id}>{liveMessage.message}</span> : null}
      </div>
      <header className={`office-tabs${itemId && !trashOpen ? " is-editor-open" : ""}`}>
        <nav className="office-tab-list" role="tablist" aria-label="办公应用">
          {apps.map((entry) => {
            const isActive = entry.id === app && !trashOpen;
            return (
              <button
                key={entry.id}
                id={`office-tab-${entry.id}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-controls="office-main"
                aria-label={entry.label}
                className={`office-tab ${isActive ? "active" : ""}`}
                style={{ ["--office-accent" as string]: entry.accent }}
                onClick={() => {
                  setTrashOpen(false);
                  onNavigate(entry.id as OfficeAppId);
                }}
                title={entry.description}
              >
                <span className="office-tab-icon" aria-hidden>
                  {entry.icon}
                </span>
                <span>{entry.shortLabel}</span>
              </button>
            );
          })}
          <button
            id="office-tab-trash"
            type="button"
            role="tab"
            aria-selected={trashOpen}
            aria-controls="office-main"
            className={`office-tab office-trash-tab ${trashOpen ? "active" : ""}`}
            data-testid="office-trash"
            onClick={() => setTrashOpen((open) => !open)}
            title="跨应用回收站：统一查看、批量恢复或彻底删除文档 / 表格 / 演示"
          >
            <span className="office-tab-icon" aria-hidden>
              🗑️
            </span>
            <span>回收站</span>
          </button>
        </nav>
        <div className="office-tabs-meta">
          <button
            type="button"
            className="office-btn ghost office-overflow-btn"
            data-testid="office-overflow"
            aria-haspopup="menu"
            aria-expanded={overflowOpen}
            aria-label="更多办公操作"
            title="更多：回收站 / 快捷键 / 工作台导入"
            onClick={() => setOverflowOpen((open) => !open)}
          >
            ⋯
          </button>
          {overflowOpen ? (
            <div className="office-overflow-menu" role="menu" aria-label="更多办公操作">
              <button
                type="button"
                role="menuitem"
                className="office-overflow-item"
                data-testid="office-workbench-import"
                onClick={() => {
                  setOverflowOpen(false);
                  openImport();
                }}
              >
                <span aria-hidden>📥</span>
                <span>工作台导入</span>
                <small>Markdown / CSV</small>
              </button>
              <button
                type="button"
                role="menuitem"
                className="office-overflow-item"
                data-testid="office-shortcuts-toggle"
                aria-keyshortcuts="?"
                onClick={() => {
                  setOverflowOpen(false);
                  openShortcuts();
                }}
              >
                <span aria-hidden>⌨</span>
                <span>快捷键</span>
                <small>?</small>
              </button>
              {totalTools > 0 ? (
                <div className="office-overflow-note" role="note">
                  Agent 工具 {totalTools} 项已接入
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </header>

      {!trashOpen && !itemId && (digest.recent.length > 0 || digest.starred.length > 0) && (
        <div
          className="office-overview"
          data-testid="office-overview"
          aria-label="最近打开与收藏"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 12,
            padding: "8px 18px 10px",
            borderBottom: "1px solid var(--office-border, rgba(128, 128, 128, 0.25))",
          }}
        >
          {digest.recent.length > 0 && (
            <div
              data-testid="office-overview-recent"
              style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}
            >
              <span className="office-hint">最近打开</span>
              {digest.recent.slice(0, 5).map(renderDigestChip)}
            </div>
          )}
          {digest.starred.length > 0 && (
            <div
              data-testid="office-overview-starred"
              style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}
            >
              <span className="office-hint">收藏</span>
              {digest.starred.slice(0, 5).map(renderDigestChip)}
            </div>
          )}
        </div>
      )}

      <div
        className="office-surface"
        id="office-main"
        ref={mainRef}
        role="tabpanel"
        aria-labelledby={trashOpen ? "office-tab-trash" : `office-tab-${active.id}`}
        tabIndex={-1}
      >
        <Suspense
          fallback={
            <div className="office-loading" role="status">
              <span className="office-spinner" aria-hidden />
              {trashOpen ? "正在打开回收站…" : `正在打开${active.shortLabel}…`}
            </div>
          }
        >
          {trashOpen ? (
            <TrashPanel notify={notify} />
          ) : itemId ? (
            <Surface.Editor id={itemId} onClose={() => onNavigate(activeId)} notify={notify} />
          ) : (
            <Surface.Home onOpen={(id) => onNavigate(activeId, id)} notify={notify} />
          )}
        </Suspense>
      </div>

      {importOpen && (
        <div
          className="office-modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setImportOpen(false);
          }}
        >
          <div className="office-modal office-import-modal" role="dialog" aria-modal="true" aria-label="从工作台导入" data-testid="office-import-modal">
            <div className="office-modal-head">
              <strong>从工作台导入</strong>
              <span className="office-hint">Markdown → 在线文档 · CSV / XLSX → 在线表格</span>
              <button type="button" className="office-btn ghost icon" aria-label="关闭" title="关闭" onClick={() => setImportOpen(false)}>
                ✕
              </button>
            </div>
            <div className="office-modal-body office-import-body">
              {artifacts === null ? (
                <div className="office-loading">
                  <span className="office-spinner" aria-hidden />
                  正在读取工作台产物…
                </div>
              ) : artifacts.length === 0 ? (
                <div className="office-empty office-import-empty">
                  <span className="office-empty-icon">🗂️</span>
                  <strong>暂无可导入的工作台产物</strong>
                  <p>先在「工作台」里生成 Markdown / CSV / XLSX 交付物，再回到这里导入为可编辑的在线内容。</p>
                </div>
              ) : (
                <div className="office-import-list">
                  {artifacts.map((artifact) => (
                    <div key={artifact.id} className="office-import-row" data-testid="office-import-row">
                      <span className="office-import-icon" aria-hidden>
                        {artifact.kind === "markdown" ? "📝" : artifact.kind === "xlsx" ? "📗" : "📄"}
                      </span>
                      <span className="office-import-main">
                        <span className="office-import-name">{artifact.name}</span>
                        <span className="office-import-meta">
                          {artifact.kind.toUpperCase()} · {artifact.size} 字节
                          {artifact.workbenchName ? ` · 来自工作台「${artifact.workbenchName}」` : ""}
                        </span>
                      </span>
                      <span className="office-chip">{artifact.importableAs === "docs" ? "→ 文档" : "→ 表格"}</span>
                      <button
                        type="button"
                        className="office-btn primary office-import-action"
                        disabled={importingId !== null}
                        onClick={() => void runImport(artifact)}
                      >
                        {importingId === artifact.id ? "导入中…" : "导入"}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Batch 16：全局快捷键总览（`?` / 顶栏按钮打开）。role=dialog + aria-modal，
          打开时由 useFocusTrap 把焦点送进弹层并循环，关闭后还给触发元素。 */}
      {shortcutsOpen && (
        <div
          className="office-modal-backdrop office-shortcuts-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeShortcuts();
          }}
        >
          <div
            ref={shortcutsOverlayRef}
            className="office-modal office-shortcuts-overlay"
            role="dialog"
            aria-modal="true"
            aria-labelledby="office-shortcuts-title"
            aria-describedby="office-shortcuts-desc"
            data-testid="office-shortcuts-overlay"
            tabIndex={-1}
          >
            <div className="office-modal-head">
              <strong id="office-shortcuts-title">键盘快捷键总览</strong>
              <span id="office-shortcuts-desc" className="office-hint">
                按 ? 随时打开；Esc 或点击空白处关闭
              </span>
              <button
                ref={shortcutsCloseRef}
                type="button"
                className="office-btn ghost icon"
                data-testid="office-shortcuts-close"
                aria-label="关闭快捷键总览"
                title="关闭（Esc）"
                onClick={closeShortcuts}
              >
                ✕
              </button>
            </div>
            <div className="office-modal-body office-shortcuts-body" tabIndex={0} aria-label="快捷键清单">
              {shortcutGroupsFor(trashOpen ? "all" : active.id).map((group) => (
                <section
                  key={group.id}
                  className="office-shortcuts-group"
                  data-testid={`office-shortcuts-group-${group.id}`}
                  aria-labelledby={`office-shortcuts-group-title-${group.id}`}
                >
                  <h4 id={`office-shortcuts-group-title-${group.id}`} className="office-shortcuts-group-title">
                    {group.title}
                  </h4>
                  <dl className="office-shortcuts-list">
                    {group.items.map((item) => (
                      <div
                        key={`${group.id}-${item.keys}-${item.label}`}
                        className="office-shortcuts-row"
                        data-testid="office-shortcuts-row"
                      >
                        <dt>
                          <kbd className="office-kbd">{item.keys}</kbd>
                        </dt>
                        <dd>{item.label}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
            <div className="office-modal-foot">
              <span className="office-hint">输入框内按 ? 仍会输入问号；Esc 关闭后焦点回到打开前的按钮。</span>
            </div>
          </div>
        </div>
      )}

      {toast && (
        // 视觉 toast 对读屏隐藏：统一由 office-live-region 以 polite 播报，避免重复。
        <div key={toast.id} className={`office-toast ${toast.kind}`} aria-hidden="true">
          {toast.message}
        </div>
      )}
    </section>
  );
}
