import { useMemo, useState, type ReactNode } from "react";
import { createOfficeFolder, deleteOfficeFolder, renameOfficeFolder, officeDownloadFile, officeGet } from "../api";
import type { OfficeFolder, OfficeNotify } from "../types";
import "./home.css";

interface ArchiveItem {
  id: string;
  filename: string;
  bytes: number;
  folderName: string | null;
  revision: number;
  currentRevision: number;
}

/**
 * The shared office home skeleton.
 *
 * Feishu's 云文档 home is the reference: one compact head (title + search +
 * sort + primary action), a row of four action cards, a hierarchical folder rail
 * on the left, and a document table on the right. Every app in the suite renders
 * through this frame so 文档 / 表格 / 演示 feel like one product.
 */

export interface OfficeHomeCard {
  id: string;
  label: string;
  hint?: string;
  icon: ReactNode;
  onClick: () => void;
  testId?: string;
  disabled?: boolean;
}

export function OfficeHomeFrame({
  title,
  meta,
  testId,
  toolbar,
  cards,
  sidebar,
  children,
}: {
  title: string;
  meta?: string;
  testId?: string;
  /** Search, sort, secondary actions. */
  toolbar?: ReactNode;
  cards?: OfficeHomeCard[];
  sidebar?: ReactNode;
  children: ReactNode;
}) {
  const [mobileSideOpen, setMobileSideOpen] = useState(false);

  return (
    <div className="oh-page" data-testid={testId}>
      <header className="oh-head">
        <div className="oh-title">
          {sidebar ? (
            <button
              type="button"
              className="office-btn ghost oh-side-drawer-toggle"
              aria-expanded={mobileSideOpen}
              aria-label="切换目录侧栏"
              title="展开或收起文件夹导航"
              onClick={() => setMobileSideOpen((v) => !v)}
            >
              📁 目录
            </button>
          ) : null}
          <h1>{title}</h1>
          {meta ? <span className="oh-meta">{meta}</span> : null}
        </div>
        {toolbar ? <div className="oh-tools">{toolbar}</div> : null}
      </header>

      {cards && cards.length > 0 ? (
        <div className="oh-cards">
          {cards.map((card) => (
            <button
              key={card.id}
              type="button"
              className="oh-card"
              data-testid={card.testId}
              onClick={card.onClick}
              disabled={card.disabled}
            >
              <span className="oh-card-icon" aria-hidden>
                {card.icon}
              </span>
              <span className="oh-card-copy">
                <span className="oh-card-label">{card.label}</span>
                {card.hint ? <span className="oh-card-hint">{card.hint}</span> : null}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="oh-body">
        {sidebar ? (
          <aside className={`oh-side${mobileSideOpen ? " is-mobile-open" : ""}`} aria-label={`${title}导航`}>
            {sidebar}
          </aside>
        ) : null}
        <section className="oh-main">{children}</section>
      </div>
    </div>
  );
}

/** A titled block inside the main column (folder grid, document table…). */
export function OfficeHomeSection({
  title,
  lead,
  extra,
  actions,
  children,
}: {
  title?: string;
  /** Left-aligned control cluster (view tabs) shown before the title. */
  lead?: ReactNode;
  extra?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="oh-section">
      {title || lead || actions ? (
        <div className="oh-section-head">
          {lead ? <div className="oh-section-lead">{lead}</div> : title ? <h2>{title}</h2> : <span />}
          {extra ? <span className="oh-section-extra">{extra}</span> : null}
          {actions ? <div className="oh-section-actions">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/**
 * Table shell for document lists: column headers above free-form rows. Each app
 * renders its own `<tr>`-like rows as `.oh-row` children.
 */
export function OfficeHomeTable({
  columns,
  children,
  empty,
}: {
  columns: string[];
  children: ReactNode;
  empty?: ReactNode;
}) {
  return (
    <div className="oh-table" role="table">
      <div className="oh-row oh-thead" role="row">
        {columns.map((label, index) => (
          <span key={`${index}-${label}`} className="oh-th" role="columnheader" data-col={index}>
            {label}
          </span>
        ))}
      </div>
      {empty ?? children}
    </div>
  );
}

export function OfficeHomeEmpty({
  icon,
  title,
  hint,
  action,
}: {
  icon: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="oh-empty">
      <span className="oh-empty-icon" aria-hidden>
        {icon}
      </span>
      <strong>{title}</strong>
      {hint ? <p>{hint}</p> : null}
      {action}
    </div>
  );
}

export interface FolderTreeNode {
  folder: OfficeFolder;
  children: FolderTreeNode[];
  depth: number;
  pathLabel: string;
}

export function buildFolderTree(folders: OfficeFolder[]): {
  roots: FolderTreeNode[];
  flat: FolderTreeNode[];
} {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const childrenMap = new Map<string | null, OfficeFolder[]>();
  for (const folder of folders) {
    const parentKey = folder.parentId && byId.has(folder.parentId) && folder.parentId !== folder.id ? folder.parentId : null;
    const list = childrenMap.get(parentKey) ?? [];
    list.push(folder);
    childrenMap.set(parentKey, list);
  }
  for (const list of childrenMap.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  }
  const visited = new Set<string>();
  const flat: FolderTreeNode[] = [];
  const build = (parentId: string | null, depth: number, prefix: string): FolderTreeNode[] => {
    if (depth > 6) return [];
    const list = childrenMap.get(parentId) ?? [];
    const nodes: FolderTreeNode[] = [];
    for (const folder of list) {
      if (visited.has(folder.id)) continue;
      visited.add(folder.id);
      const pathLabel = prefix ? `${prefix} / ${folder.name}` : folder.name;
      const node: FolderTreeNode = { folder, children: [], depth, pathLabel };
      flat.push(node);
      node.children = build(folder.id, depth + 1, pathLabel);
      nodes.push(node);
    }
    return nodes;
  };
  const roots = build(null, 0, "");
  return { roots, flat };
}

/**
 * Shared Feishu Cloud Space folder sidebar with nested subfolder creation,
 * rename, and safe delete across Online Docs, Sheets, and Slides.
 */
export function OfficeFolderSidebar({
  folders,
  activeFolderId,
  allLabel = "全部文件",
  onSelectFolder,
  onFoldersChange,
  onAfterDelete,
  notify,
}: {
  folders: OfficeFolder[];
  activeFolderId: string | null;
  allLabel?: string;
  onSelectFolder: (folderId: string | null) => void;
  onFoldersChange: (folders: OfficeFolder[]) => void;
  onAfterDelete?: () => void;
  notify: OfficeNotify;
}) {
  const { roots } = useMemo(() => buildFolderTree(folders), [folders]);
  const [copies, setCopies] = useState<{name: string; files: ArchiveItem[]} | null>(null);
  const showCopies = async () => {
    const name = folders.find(f => f.id === activeFolderId)?.name ?? "全部文件";
    const query = activeFolderId ? "?folderId=" + encodeURIComponent(activeFolderId) : "";
    try {
      const {files} = await officeGet<{files: ArchiveItem[]}>("/archives" + query);
      setCopies({name, files});
    } catch (error) {
      notify(error instanceof Error ? error.message : "无法读取导出副本", "error");
    }
  };
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [dialog, setDialog] = useState<
    | { mode: "create"; parent?: OfficeFolder }
    | { mode: "rename"; folder: OfficeFolder }
    | { mode: "delete"; folder: OfficeFolder }
    | null
  >(null);
  const [nameInput, setNameInput] = useState("");
  const [busy, setBusy] = useState(false);

  const openCreate = (parent?: OfficeFolder) => {
    setNameInput("");
    setDialog({ mode: "create", parent });
  };

  const openRename = (folder: OfficeFolder) => {
    setNameInput(folder.name);
    setDialog({ mode: "rename", folder });
  };

  const toggleCollapse = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submitForm = async () => {
    if (!dialog || dialog.mode === "delete" || busy) return;
    const trimmed = nameInput.trim();
    if (!trimmed) {
      notify("文件夹名称不能为空", "error");
      return;
    }
    setBusy(true);
    try {
      if (dialog.mode === "create") {
        const created = await createOfficeFolder({
          name: trimmed,
          ...(dialog.parent ? { parentId: dialog.parent.id } : {}),
        });
        onFoldersChange([...folders, created]);
        if (dialog.parent) {
          setCollapsed((prev) => {
            const next = new Set(prev);
            next.delete(dialog.parent!.id);
            return next;
          });
        }
        onSelectFolder(created.id);
        notify(`已创建文件夹「${created.name}」`);
      } else {
        const updated = await renameOfficeFolder(dialog.folder.id, trimmed);
        onFoldersChange(folders.map((item) => (item.id === updated.id ? updated : item)));
        notify(`已重命名为「${updated.name}」`);
      }
      setDialog(null);
    } catch (error) {
      notify(error instanceof Error ? error.message : "操作文件夹失败", "error");
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!dialog || dialog.mode !== "delete" || busy) return;
    setBusy(true);
    try {
      const target = dialog.folder;
      await deleteOfficeFolder(target.id);
      onFoldersChange(
        folders
          .filter((item) => item.id !== target.id)
          .map((item) => (item.parentId === target.id ? { ...item, parentId: target.parentId } : item)),
      );
      if (activeFolderId === target.id) onSelectFolder(null);
      setDialog(null);
      notify(`已删除文件夹「${target.name}」，其中文件已移回上级目录`);
      onAfterDelete?.();
    } catch (error) {
      notify(error instanceof Error ? error.message : "删除文件夹失败", "error");
    } finally {
      setBusy(false);
    }
  };

  const renderNodes = (nodes: FolderTreeNode[]): ReactNode =>
    nodes.map((node) => {
      const isActive = activeFolderId === node.folder.id;
      const hasChildren = node.children.length > 0;
      const isCollapsed = collapsed.has(node.folder.id);
      return (
        <div key={node.folder.id} className="oh-folder-tree-node">
          <div
            className={`oh-side-row ${isActive ? "active" : ""}`}
            style={{ paddingLeft: `${node.depth * 12}px` }}
          >
            {hasChildren ? (
              <button
                type="button"
                className="oh-folder-caret"
                aria-label={isCollapsed ? "展开子文件夹" : "折叠子文件夹"}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleCollapse(node.folder.id);
                }}
              >
                {isCollapsed ? "▸" : "▾"}
              </button>
            ) : (
              <span className="oh-folder-caret-spacer" aria-hidden />
            )}
            <button
              type="button"
              className={`oh-side-item ${isActive ? "active" : ""}`}
              onClick={() => onSelectFolder(node.folder.id)}
              title={node.pathLabel}
            >
              <span className="oh-side-ico" aria-hidden>
                📁
              </span>
              <span className="oh-side-name">{node.folder.name}</span>
            </button>
            <span className="oh-side-ops">
              {node.depth < 4 ? (
                <button
                  type="button"
                  className="oh-side-op"
                  title="新建子文件夹"
                  aria-label="新建子文件夹"
                  onClick={() => openCreate(node.folder)}
                >
                  ＋
                </button>
              ) : null}
              <button
                type="button"
                className="oh-side-op"
                title="重命名文件夹"
                aria-label="重命名文件夹"
                onClick={() => openRename(node.folder)}
              >
                ✎
              </button>
              <button
                type="button"
                className="oh-side-op danger"
                title="删除文件夹"
                aria-label="删除文件夹"
                onClick={() => setDialog({ mode: "delete", folder: node.folder })}
              >
                ✕
              </button>
            </span>
          </div>
          {hasChildren && !isCollapsed ? renderNodes(node.children) : null}
        </div>
      );
    });

  return (
    <>
      <div className="oh-side-group" data-testid="office-folder-tree">
        <div className="oh-side-head">
          <span>云空间文件夹</span>
          <button
            type="button"
            className="oh-side-add"
            data-testid="office-folder-add"
            title="新建文件夹"
            aria-label="新建文件夹"
            onClick={() => openCreate()}
          >
            ＋
          </button>
        </div>
        <button
          type="button"
          className={`oh-side-item ${!activeFolderId ? "active" : ""}`}
          onClick={() => onSelectFolder(null)}
        >
          <span className="oh-side-ico" aria-hidden>
            🗂️
          </span>
          <span className="oh-side-name">{allLabel}</span>
        </button>
        {roots.length > 0 ? renderNodes(roots) : <div className="oh-side-empty">点击右上 ＋ 新建文件夹</div>}
        <button type="button" className="oh-side-item" onClick={() => void showCopies()}>
          <span className="oh-side-ico" aria-hidden>↓</span>
          <span className="oh-side-name">{activeFolderId ? "本文件夹的导出副本" : "全部导出副本"}</span>
        </button>
      </div>

      {copies ? (
        <div className="office-modal-backdrop" role="presentation" onMouseDown={e => {
          if (e.target === e.currentTarget) setCopies(null);
        }}>
          <div className="office-modal oh-archive-modal" role="dialog" aria-modal="true" aria-label="导出副本"
            onKeyDown={e => { if (e.key === "Escape") setCopies(null); }}>
            <div className="office-modal-head">
              <strong>导出副本 · {copies.name}</strong>
              <button type="button" autoFocus className="office-btn ghost icon" aria-label="关闭" onClick={() => setCopies(null)}>✕</button>
            </div>
            <div className="office-modal-body">
              <p className="office-hint">{copies.files.length ? "副本随原件移动和删除。下载保留导出时的内容。" : "这里还没有归档的导出副本。"}</p>
              {copies.files.map(file => (
                <div key={file.id} className="oh-archive-row">
                  <div>
                    <strong>{file.filename}</strong>
                    <div className="office-hint">{file.folderName || "根目录"} · 原件 v{file.revision}
                      {file.revision !== file.currentRevision ? "（历史版本）" : ""} · {Math.ceil(file.bytes / 1024)} KB</div>
                  </div>
                  <button type="button" className="office-btn" aria-label={"下载 " + file.filename}
                    onClick={() => void officeDownloadFile("/archives/" + encodeURIComponent(file.id), file.filename)
                      .catch(() => notify("下载失败，请刷新并核对副本是否可用", "error"))}>下载</button>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {dialog && dialog.mode !== "delete" ? (
        <div
          className="office-modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !busy) setDialog(null);
          }}
        >
          <div className="office-modal" role="dialog" aria-modal="true" aria-label={dialog.mode === "create" ? "新建文件夹" : "重命名文件夹"}>
            <div className="office-modal-head">
              <strong>
                {dialog.mode === "create"
                  ? dialog.parent
                    ? `在「${dialog.parent.name}」下新建子文件夹`
                    : "新建文件夹"
                  : "重命名文件夹"}
              </strong>
              <button type="button" className="office-btn ghost icon" aria-label="关闭" onClick={() => setDialog(null)}>
                ✕
              </button>
            </div>
            <form
              className="office-modal-body"
              onSubmit={(e) => {
                e.preventDefault();
                void submitForm();
              }}
            >
              <div className="office-field">
                <label htmlFor="oh-folder-name-input">文件夹名称</label>
                <input
                  id="oh-folder-name-input"
                  className="office-input"
                  autoFocus
                  maxLength={80}
                  value={nameInput}
                  placeholder="例如：Q4 规划、财务台账…"
                  onChange={(e) => setNameInput(e.target.value)}
                />
              </div>
              <div className="office-modal-foot">
                <button type="button" className="office-btn" disabled={busy} onClick={() => setDialog(null)}>
                  取消
                </button>
                <button type="submit" className="office-btn primary" disabled={busy || !nameInput.trim()}>
                  {busy ? "保存中…" : dialog.mode === "create" ? "创建" : "保存"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {dialog && dialog.mode === "delete" ? (
        <div
          className="office-modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !busy) setDialog(null);
          }}
        >
          <div className="office-modal" role="dialog" aria-modal="true" aria-label="删除文件夹">
            <div className="office-modal-head">
              <strong>删除文件夹「{dialog.folder.name}」？</strong>
              <button type="button" className="office-btn ghost icon" aria-label="关闭" onClick={() => setDialog(null)}>
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <p className="office-hint">删除文件夹不会删除其中的文档、表格或演示，内部文件将自动移回根目录。</p>
              <div className="office-modal-foot">
                <button type="button" className="office-btn" disabled={busy} onClick={() => setDialog(null)}>
                  取消
                </button>
                <button type="button" className="office-btn danger" disabled={busy} onClick={() => void confirmDelete()}>
                  {busy ? "删除中…" : "确认删除"}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
