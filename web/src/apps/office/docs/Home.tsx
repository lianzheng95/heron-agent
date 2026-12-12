/**
 * 在线文档列表页（OfficeHome）：云空间文件夹 + 视图筛选 + 搜索 + 新建模板 +
 * 行内操作与回收站语义。深链由套件外壳负责，这里只调用 onOpen(id)。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createOfficeFolder,
  deleteOfficeFolder,
  listOfficeFolders,
  renameOfficeFolder,
} from "../api";
import type { OfficeHomeProps } from "../surface";
import type { OfficeFolder } from "../types";
import {
  createDoc,
  deleteDocForever,
  duplicateDoc,
  fetchDocTree,
  fetchTemplates,
  listDocs,
  patchDoc,
  patchDocTree,
  restoreDoc,
  trashDoc,
} from "./api";
import {
  OfficeHomeEmpty,
  OfficeHomeFrame,
  OfficeHomeSection,
  OfficeHomeTable,
} from "../home/OfficeHomeFrame";
import { relativeTime } from "./model";
import {
  treeDropPlan,
  treeDropRequestBody,
  treeDropZoneAt,
  type TreeDropTarget,
  type TreeDropZone,
} from "./page-tree";
import { DOC_TEMPLATE_CATEGORIES, groupTemplatesByCategory } from "./templates";
import { translatedDocBadge, translatedFromDescription } from "./translate";
import { ConfirmDialog, Modal, PromptDialog } from "./ui";
import type { DocTemplateCatalog, DocTemplateDef, DocTreeNode, DocsItem } from "./types";

type View = "all" | "starred" | "recent" | "trash";
type Sort = "updated" | "created" | "title";

const VIEWS: Array<{ id: View; label: string; hint: string }> = [
  { id: "all", label: "全部文档", hint: "全部未删除的文档" },
  { id: "starred", label: "我的收藏", hint: "标记为收藏的文档" },
  { id: "recent", label: "最近", hint: "最近更新的 20 篇文档" },
  { id: "trash", label: "回收站", hint: "已移入回收站的文档，可恢复或彻底删除" },
];

const SORTS: Array<{ id: Sort; label: string }> = [
  { id: "updated", label: "最近更新" },
  { id: "created", label: "创建时间" },
  { id: "title", label: "标题排序" },
];

function previewOf(item: DocsItem): string {
  return item.preview?.trim() || "空白文档";
}

function matches(item: DocsItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return `${item.title}\n${item.preview ?? ""}`.toLowerCase().includes(needle);
}

interface DocTreeNodesProps {
  nodes: DocTreeNode[];
  collapsed: Set<string>;
  onOpen: (id: string) => void;
  onToggle: (id: string) => void;
  /** Batch 9：页面树拖拽移动 / 同级排序（Home.tsx 负责防环、深度与乐观更新）。 */
  draggingId: string | null;
  dropHint: { id: string; zone: TreeDropZone } | null;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  onDragOverNode: (id: string, zone: TreeDropZone) => void;
  onDropNode: (id: string, zone: TreeDropZone) => void;
}

/**
 * 文档首页页面树（Batch 3 / Batch 9）：按 parentId 递归展示，可折叠/展开、点击打开；
 * 没有父子关系时就是一层平铺列表（和之前的列表页一致，不额外嵌套）。
 * Batch 9：节点可拖拽 —— 落在上 / 下边缘 = 同级前 / 后插入，落在中间 = 成为子页面，
 * 由 Home.tsx 换算成 `PATCH /docs/:id/tree` 并做乐观更新 + 失败回滚。
 */
function DocTreeNodes({
  nodes,
  collapsed,
  onOpen,
  onToggle,
  draggingId,
  dropHint,
  onDragStart,
  onDragEnd,
  onDragOverNode,
  onDropNode,
}: DocTreeNodesProps) {
  return (
    <ul className="doc-tree-list">
      {nodes.map((node) => {
        const hasChildren = node.children.length > 0;
        const isCollapsed = collapsed.has(node.id);
        const hint = dropHint?.id === node.id ? dropHint.zone : null;
        return (
          <li
            key={node.id}
            className={`doc-tree-item ${draggingId === node.id ? "dragging" : ""} ${hint ? `drop-${hint}` : ""}`}
            data-depth={node.depth}
            data-id={node.id}
          >
            <div
              className="doc-tree-row"
              data-testid="docs-tree-row"
              draggable
              title="拖拽调整父级 / 同级顺序"
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", node.id);
                onDragStart(node.id);
              }}
              onDragEnd={onDragEnd}
              onDragOver={(event) => {
                if (!draggingId || draggingId === node.id) return;
                // 拖动自身 / 自身子树时仍允许悬停（由 Home.tsx 的 treeDropPlan 拒绝并提示），
                // 但自身不接收放置，避免出现「拖到自己身上」的假高亮。
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                const rect = event.currentTarget.getBoundingClientRect();
                onDragOverNode(node.id, treeDropZoneAt(event.clientY - rect.top, rect.height));
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (!draggingId || draggingId === node.id) return;
                const rect = event.currentTarget.getBoundingClientRect();
                onDropNode(node.id, treeDropZoneAt(event.clientY - rect.top, rect.height));
              }}
            >
              <button
                type="button"
                className={`doc-tree-toggle ${hasChildren ? "" : "empty"}`}
                data-testid={hasChildren ? "docs-tree-toggle" : undefined}
                aria-label={isCollapsed ? "展开子页面" : "折叠子页面"}
                aria-expanded={hasChildren ? !isCollapsed : undefined}
                disabled={!hasChildren}
                onClick={() => onToggle(node.id)}
              >
                {hasChildren ? (isCollapsed ? "▸" : "▾") : "•"}
              </button>
              <button
                type="button"
                className="doc-tree-link"
                data-testid="docs-tree-node"
                title={`打开《${node.title || "未命名文档"}》`}
                onClick={() => onOpen(node.id)}
              >
                <span className="doc-tree-icon" aria-hidden>
                  {node.icon ?? "📄"}
                </span>
                <span className="doc-tree-name">{node.title || "未命名文档"}</span>
                <span className="doc-tree-meta">
                  {hasChildren ? `${node.children.length} 个子页面 · ` : ""}
                  {relativeTime(node.updatedAt)}
                </span>
              </button>
            </div>
            {hasChildren && !isCollapsed ? (
              <DocTreeNodes
                nodes={node.children}
                collapsed={collapsed}
                onOpen={onOpen}
                onToggle={onToggle}
                draggingId={draggingId}
                dropHint={dropHint}
                onDragStart={onDragStart}
                onDragEnd={onDragEnd}
                onDragOverNode={onDragOverNode}
                onDropNode={onDropNode}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function OfficeHome({ onOpen, notify }: OfficeHomeProps) {
  const [items, setItems] = useState<DocsItem[]>([]);
  const [folders, setFolders] = useState<OfficeFolder[]>([]);
  /** 页面树（Batch 3）：与列表并行加载；无父子关系时展示平铺根页面。 */
  const [tree, setTree] = useState<DocTreeNode[]>([]);
  const [treeLoading, setTreeLoading] = useState(true);
  const [collapsedTree, setCollapsedTree] = useState<Set<string>>(new Set());
  /** 页面树拖拽（Batch 9）：拖动中的节点 id / 悬停放置提示（before / inside / after）。 */
  const [treeDragId, setTreeDragId] = useState<string | null>(null);
  const [treeDropHint, setTreeDropHint] = useState<{ id: string; zone: TreeDropZone } | null>(null);
  /** 页面移动请求进行中：防止拖拽重叠触发重复 PATCH。 */
  const [treeMoving, setTreeMoving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>("all");
  const [folderId, setFolderId] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("updated");
  const [query, setQuery] = useState("");
  const [searchHits, setSearchHits] = useState<DocsItem[] | null>(null);
  const [templateOpen, setTemplateOpen] = useState(false);
  /** 模板库（Batch 4）：20 套 / 6 分类，首次打开弹窗时从服务端加载。 */
  const [templates, setTemplates] = useState<DocTemplateCatalog | null>(null);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [renameTarget, setRenameTarget] = useState<DocsItem | null>(null);
  const [moveTarget, setMoveTarget] = useState<DocsItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DocsItem | null>(null);
  const [folderPrompt, setFolderPrompt] = useState<"create" | OfficeFolder | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<OfficeFolder | null>(null);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setTreeLoading(true);
    try {
      const [documents, folderList, treeNodes] = await Promise.all([
        listDocs({
          trashed: view === "trash",
          starred: view === "starred",
          folderId: folderId ?? undefined,
          sort,
          limit: 200,
        }),
        listOfficeFolders(),
        fetchDocTree(),
      ]);
      if (!mountedRef.current) return;
      setItems(documents);
      setFolders(folderList);
      setTree(treeNodes);
    } catch (error) {
      notify(error instanceof Error ? error.message : "加载文档失败", "error");
    } finally {
      if (mountedRef.current) {
        setLoading(false);
        setTreeLoading(false);
      }
    }
  }, [view, folderId, sort, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  // 服务端搜索（本地即时过滤 + 300ms 防抖后的服务端结果）。
  useEffect(() => {
    const keyword = query.trim();
    if (!keyword || view === "trash") {
      setSearchHits(null);
      return;
    }
    // 先回到本地过滤，等服务端结果回来再替换，避免显示上一个关键词的结果。
    setSearchHits(null);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      listDocs({ trashed: false, starred: view === "starred", folderId: folderId ?? undefined, query: keyword, sort, limit: 50 })
        .then((hits) => {
          if (!cancelled) setSearchHits(hits);
        })
        .catch(() => {
          if (!cancelled) setSearchHits(null);
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, view, folderId, sort]);

  const displayed = useMemo(() => {
    if (searchHits) return searchHits;
    const base = view === "recent" ? [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 20) : items;
    return base.filter((item) => matches(item, query));
  }, [items, searchHits, query, view]);

  const withBusy = async (id: string, task: () => Promise<void>) => {
    setBusyIds((current) => new Set(current).add(id));
    try {
      await task();
    } finally {
      setBusyIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  };

  const toggleTreeNode = (id: string) => {
    setCollapsedTree((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const resetTreeDrag = () => {
    setTreeDragId(null);
    setTreeDropHint(null);
  };

  /**
   * 页面树拖拽落下（Batch 9）：先在客户端做防环 / 深度 5 / 非自身子树校验，
   * 合法时立即乐观更新（父级自动展开），再 `PATCH /docs/:id/tree`（服务端严格校验并
   * 把同级 treeOrder 重排为连续整数）；请求失败回滚到拖动前的树并提示中文错误。
   */
  const moveTreeNode = async (target: TreeDropTarget) => {
    const source = treeDragId;
    resetTreeDrag();
    if (!source || treeMoving) return;
    const plan = treeDropPlan(tree, source, target);
    if (!plan.ok) {
      notify(plan.error, "error");
      return;
    }
    const previousTree = tree;
    const previousCollapsed = collapsedTree;
    setTree(plan.nodes);
    // 目标父级自动展开，避免被移动的页面看起来「消失」。
    if (plan.parentId) {
      const parentId = plan.parentId;
      setCollapsedTree((current) => {
        if (!current.has(parentId)) return current;
        const next = new Set(current);
        next.delete(parentId);
        return next;
      });
    }
    setTreeMoving(true);
    try {
      await patchDocTree(source, treeDropRequestBody(plan));
      try {
        const refreshed = await fetchDocTree();
        if (mountedRef.current) setTree(refreshed);
      } catch {
        // 乐观树已经正确；刷新失败（网络抖动）不打断用户，服务端保存成功即可。
      }
      notify("已调整页面位置");
    } catch (error) {
      if (mountedRef.current) {
        setTree(previousTree);
        setCollapsedTree(previousCollapsed);
      }
      notify(error instanceof Error ? error.message : "移动页面失败，已还原", "error");
    } finally {
      if (mountedRef.current) setTreeMoving(false);
    }
  };

  const loadTemplates = useCallback(async () => {
    setTemplatesLoading(true);
    setTemplateError(null);
    try {
      const catalog = await fetchTemplates();
      if (!mountedRef.current) return;
      setTemplates(catalog);
      if (!catalog.templates.length) setTemplateError("模板库为空，可先从空白文档开始");
    } catch (error) {
      if (!mountedRef.current) return;
      setTemplateError(error instanceof Error ? error.message : "加载模板失败");
    } finally {
      if (mountedRef.current) setTemplatesLoading(false);
    }
  }, []);

  const openTemplateModal = () => {
    setTemplateOpen(true);
    if (!templates && !templatesLoading) void loadTemplates();
  };

  const templateGroups = useMemo(
    () => groupTemplatesByCategory(templates?.categories ?? DOC_TEMPLATE_CATEGORIES, templates?.templates ?? []),
    [templates],
  );

  /** 空白文档：不带 markdown 直接创建。 */
  const createBlankDoc = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const item = await createDoc({
        title: "未命名文档",
        ...(folderId && view !== "trash" ? { folderId } : {}),
      });
      setTemplateOpen(false);
      notify(`已创建《${item.title}》`);
      onOpen(item.id);
    } catch (error) {
      notify(error instanceof Error ? error.message : "创建文档失败", "error");
    } finally {
      setCreating(false);
    }
  };

  const openTemplate = async (template: DocTemplateDef) => {
    if (creating) return;
    setCreating(true);
    try {
      // 模板内容就是 Markdown：走 POST /docs {markdown} 的同一套块解析链路。
      const item = await createDoc({
        title: template.title,
        icon: template.icon,
        markdown: template.markdown,
        ...(folderId && view !== "trash" ? { folderId } : {}),
      });
      setTemplateOpen(false);
      notify(`已从模板「${template.name}」创建《${item.title}》`);
      onOpen(item.id);
    } catch (error) {
      notify(error instanceof Error ? error.message : "创建文档失败", "error");
    } finally {
      setCreating(false);
    }
  };

  const toggleStar = (item: DocsItem) =>
    withBusy(item.id, async () => {
      try {
        const response = await patchDoc(item.id, { starred: !item.starred });
        setItems((current) => current.map((entry) => (entry.id === item.id ? response.item : entry)));
        setSearchHits((current) => current?.map((entry) => (entry.id === item.id ? response.item : entry)) ?? null);
      } catch (error) {
        notify(error instanceof Error ? error.message : "更新收藏失败", "error");
      }
    });

  const moveToTrash = (item: DocsItem) =>
    withBusy(item.id, async () => {
      try {
        await trashDoc(item.id);
        notify(`《${item.title}》已移入回收站`);
        await load();
      } catch (error) {
        notify(error instanceof Error ? error.message : "移入回收站失败", "error");
      }
    });

  const restoreItem = (item: DocsItem) =>
    withBusy(item.id, async () => {
      try {
        await restoreDoc(item.id);
        notify(`《${item.title}》已恢复`);
        await load();
      } catch (error) {
        notify(error instanceof Error ? error.message : "恢复失败", "error");
      }
    });

  const duplicate = (item: DocsItem) =>
    withBusy(item.id, async () => {
      try {
        const copy = await duplicateDoc(item.id);
        notify(`已复制为《${copy.title}》`);
        await load();
      } catch (error) {
        notify(error instanceof Error ? error.message : "复制失败", "error");
      }
    });

  const currentView = VIEWS.find((entry) => entry.id === view)!;

  return (
    <>
      <OfficeHomeFrame
        title="文档"
        meta={loading ? "加载中…" : `${displayed.length} 篇`}
        toolbar={
          <>
            <input
              className="office-search"
              data-testid="docs-search"
              value={query}
              placeholder="搜索标题或正文…"
              aria-label="搜索文档"
              onChange={(event) => setQuery(event.target.value)}
            />
            <select
              className="office-select"
              value={sort}
              aria-label="排序方式"
              title="排序方式"
              onChange={(event) => setSort(event.target.value as Sort)}
            >
              {SORTS.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="office-btn primary"
              data-testid="docs-new"
              onClick={() => openTemplateModal()}
              disabled={creating}
            >
              ＋ 新建
            </button>
          </>
        }
        cards={[
          {
            id: "blank",
            icon: "📄",
            label: "新建文档",
            hint: "空白页，直接开始写",
            testId: "docs-card-blank",
            disabled: creating,
            onClick: () => void createBlankDoc(),
          },
          {
            id: "template",
            icon: "🧩",
            label: "从模板新建",
            hint: templates ? `${templates.total} 套模板` : "模板库",
            testId: "docs-card-template",
            onClick: () => openTemplateModal(),
          },
          {
            id: "starred",
            icon: "⭐",
            label: "我的收藏",
            hint: "星标过的文档",
            testId: "docs-card-starred",
            onClick: () => setView("starred"),
          },
          {
            id: "trash",
            icon: "🗑️",
            label: "回收站",
            hint: "删除后可恢复",
            testId: "docs-card-trash",
            onClick: () => setView("trash"),
          },
        ]}
        sidebar={
          <>
            <div className="oh-side-group">
              <div className="oh-side-head">
                <span>我的文件夹</span>
                <button
                  type="button"
                  className="oh-side-add"
                  title="新建文件夹"
                  aria-label="新建文件夹"
                  onClick={() => setFolderPrompt("create")}
                >
                  ＋
                </button>
              </div>
              <button
                type="button"
                className={`oh-side-item ${folderId === null ? "active" : ""}`}
                onClick={() => setFolderId(null)}
              >
                <span className="oh-side-ico" aria-hidden>
                  🗂️
                </span>
                <span className="oh-side-name">全部文档</span>
              </button>
              {folders.map((folder) => (
                <div
                  key={folder.id}
                  className={`oh-side-row ${folderId === folder.id ? "active" : ""}`}
                >
                  <button
                    type="button"
                    className={`oh-side-item ${folderId === folder.id ? "active" : ""}`}
                    onClick={() => setFolderId(folder.id)}
                    title={folder.name}
                  >
                    <span className="oh-side-ico" aria-hidden>
                      📁
                    </span>
                    <span className="oh-side-name">{folder.name}</span>
                  </button>
                  <span className="oh-side-ops">
                    <button
                      type="button"
                      className="oh-side-op"
                      title="重命名文件夹"
                      aria-label="重命名文件夹"
                      onClick={() => setFolderPrompt(folder)}
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      className="oh-side-op danger"
                      title="删除文件夹"
                      aria-label="删除文件夹"
                      onClick={() => setDeleteFolderTarget(folder)}
                    >
                      ✕
                    </button>
                  </span>
                </div>
              ))}
            </div>

            <div className="oh-side-group" data-testid="docs-tree" aria-label="页面树">
              <div className="oh-side-head">
                <span>页面树</span>
                <span className="oh-side-count">
                  {treeLoading ? "…" : tree.length ? `${tree.length}` : "0"}
                </span>
              </div>
              {treeLoading ? (
                <div className="oh-side-empty">正在加载…</div>
              ) : tree.length === 0 ? (
                <div className="oh-side-empty">还没有子页面</div>
              ) : (
                <>
                  <DocTreeNodes
                    nodes={tree}
                    collapsed={collapsedTree}
                    onOpen={onOpen}
                    onToggle={toggleTreeNode}
                    draggingId={treeDragId}
                    dropHint={treeDropHint}
                    onDragStart={setTreeDragId}
                    onDragEnd={resetTreeDrag}
                    onDragOverNode={(id, zone) => setTreeDropHint({ id, zone })}
                    onDropNode={(id, zone) => void moveTreeNode({ id, zone })}
                  />
                  <div
                    className={`doc-tree-root-drop ${treeDragId ? "active" : ""}`}
                    data-testid="docs-tree-root-drop"
                    aria-hidden={treeDragId ? undefined : true}
                    onDragOver={(event) => {
                      if (!treeDragId) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      setTreeDropHint(null);
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (!treeDragId) return;
                      void moveTreeNode({ root: true });
                    }}
                  >
                    {treeMoving ? "正在保存页面位置…" : "拖到这里移到根页面"}
                  </div>
                </>
              )}
            </div>
          </>
        }
      >
        {folders.length > 0 && view === "all" ? (
          <OfficeHomeSection title="文件夹" extra={`${folders.length} 个`}>
            <div className="oh-grid">
              {folders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  className="oh-folder"
                  onClick={() => setFolderId(folder.id)}
                  title={`打开文件夹「${folder.name}」`}
                >
                  <span className="oh-folder-icon" aria-hidden>
                    📁
                  </span>
                  <span className="oh-folder-name">{folder.name}</span>
                </button>
              ))}
            </div>
          </OfficeHomeSection>
        ) : null}

        <OfficeHomeSection
          lead={
            <div className="office-toolbar doc-view-bar">
              {VIEWS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={`office-chip ${view === entry.id ? "active" : ""}`}
                  data-testid={entry.id === "trash" ? "docs-trash-toggle" : undefined}
                  onClick={() => {
                    setView(entry.id);
                    setQuery("");
                  }}
                  title={entry.hint}
                >
                  {entry.label}
                </button>
              ))}
            </div>
          }
          extra={loading ? "加载中…" : `${displayed.length} 篇`}
        >
          {loading ? (
            <div className="office-loading" role="status">
              <span className="office-spinner" aria-hidden />
              正在加载文档…
            </div>
          ) : displayed.length === 0 ? (
            <OfficeHomeEmpty
              icon={view === "trash" ? "🗑️" : query ? "🔍" : "📄"}
              title={
                view === "trash"
                  ? "回收站是空的"
                  : query
                    ? `没有找到与「${query.trim()}」匹配的文档`
                    : view === "starred"
                      ? "还没有收藏的文档"
                      : "还没有文档"
              }
              hint={
                view === "trash"
                  ? "移入回收站的文档会出现在这里，可随时恢复。"
                  : query
                    ? "换个关键词，或者直接新建一篇。"
                    : "从空白页或模板开始，也可以让 Heron Agent 帮你起草。"
              }
              action={
                view !== "trash" && !query ? (
                  <button type="button" className="office-btn primary" onClick={() => openTemplateModal()}>
                    ＋ 新建第一篇文档
                  </button>
                ) : undefined
              }
            />
          ) : (
            <OfficeHomeTable columns={["标题", "修改时间", "创建时间", ""]}>
              {displayed.map((item) => {
                const busy = busyIds.has(item.id);
                const translatedBadge = translatedDocBadge(item);
                return (
                  <div
                    key={item.id}
                    className={`oh-row ${busy ? "busy" : ""}`}
                    role="row"
                    data-testid="docs-row"
                    data-id={item.id}
                    tabIndex={0}
                    onClick={() => onOpen(item.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onOpen(item.id);
                      }
                    }}
                  >
                    <span className="oh-cell oh-cell-title">
                      <span className="oh-cell-icon" aria-hidden>
                        {item.icon ?? "📄"}
                      </span>
                      <span className="oh-cell-name">{item.title}</span>
                      {item.starred ? (
                        <span className="office-star" title="已收藏" aria-label="已收藏">
                          ★
                        </span>
                      ) : null}
                      {translatedBadge ? (
                        <span
                          className="doc-row-badge doc-translated-badge"
                          data-testid="doc-translated-badge"
                          title={translatedFromDescription(item) ?? "AI 整篇翻译生成的副本"}
                        >
                          {translatedBadge}
                        </span>
                      ) : null}
                    </span>
                    <span className="oh-cell" title={item.updatedAt}>
                      {relativeTime(item.updatedAt)}
                    </span>
                    <span className="oh-cell" title={item.createdAt}>
                      {relativeTime(item.createdAt)}
                    </span>
                    <span className="oh-row-ops" onClick={(event) => event.stopPropagation()}>
                      {view === "trash" ? (
                        <>
                          <button
                            type="button"
                            className="oh-op"
                            title="恢复"
                            aria-label="恢复"
                            disabled={busy}
                            onClick={() => void restoreItem(item)}
                          >
                            ↩
                          </button>
                          <button
                            type="button"
                            className="oh-op danger"
                            title="彻底删除"
                            aria-label="彻底删除"
                            disabled={busy}
                            onClick={() => setDeleteTarget(item)}
                          >
                            ✕
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="oh-op"
                            title="重命名"
                            aria-label="重命名"
                            disabled={busy}
                            onClick={() => setRenameTarget(item)}
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            className="oh-op"
                            title={item.starred ? "取消收藏" : "收藏"}
                            aria-label={item.starred ? "取消收藏" : "收藏"}
                            disabled={busy}
                            onClick={() => void toggleStar(item)}
                          >
                            <span className={item.starred ? "office-star" : ""}>
                              {item.starred ? "★" : "☆"}
                            </span>
                          </button>
                          <button
                            type="button"
                            className="oh-op"
                            title="复制"
                            aria-label="复制"
                            disabled={busy}
                            onClick={() => void duplicate(item)}
                          >
                            ⧉
                          </button>
                          <button
                            type="button"
                            className="oh-op"
                            title="移动到文件夹"
                            aria-label="移动到文件夹"
                            disabled={busy}
                            onClick={() => setMoveTarget(item)}
                          >
                            📁
                          </button>
                          <button
                            type="button"
                            className="oh-op danger"
                            title="移入回收站"
                            aria-label="移入回收站"
                            disabled={busy}
                            onClick={() => void moveToTrash(item)}
                          >
                            🗑
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                );
              })}
            </OfficeHomeTable>
          )}
        </OfficeHomeSection>
      </OfficeHomeFrame>

      {templateOpen ? (
        <Modal title="新建文档" onClose={() => setTemplateOpen(false)} width={760} className="doc-template-modal">
          <p className="doc-dialog-text">
            {templates
              ? `共 ${templates.total} 套模板 / ${templateGroups.length} 个分类；也可以从空白文档自由书写。`
              : "选择一个模板开始，或从空白文档自由书写。"}
          </p>
          <div className="doc-template-catalog" data-testid="docs-template-catalog">
            <section className="doc-template-category" data-testid="docs-template-category-blank">
              <div className="doc-template-category-head">
                <strong>空白</strong>
                <span className="doc-template-category-desc">从零开始，自由写作</span>
              </div>
              <div className="doc-template-grid">
                <button
                  type="button"
                  className="doc-template-card"
                  data-testid="docs-template-blank"
                  disabled={creating}
                  onClick={() => void createBlankDoc()}
                >
                  <span className="doc-template-icon" aria-hidden>
                    📄
                  </span>
                  <span className="doc-template-name">空白文档</span>
                  <span className="doc-template-desc">从零开始自由书写</span>
                </button>
              </div>
            </section>
            {templatesLoading ? (
              <div className="doc-template-loading" data-testid="docs-template-loading" role="status">
                正在加载模板库…
              </div>
            ) : null}
            {templateError ? (
              <div className="doc-template-error" data-testid="docs-template-error" role="status">
                {templateError}
                <button type="button" className="office-btn ghost" onClick={() => void loadTemplates()}>
                  重试
                </button>
              </div>
            ) : null}
            {!templatesLoading && templates
              ? templateGroups.map((group) => (
                  <section
                    key={group.id}
                    className="doc-template-category"
                    data-testid={`docs-template-category-${group.id}`}
                    data-count={group.templates.length}
                  >
                    <div className="doc-template-category-head">
                      <strong>{group.label}</strong>
                      <span className="doc-template-category-desc">{group.description}</span>
                      <span className="doc-template-category-count">{group.templates.length} 套</span>
                    </div>
                    {group.templates.length ? (
                      <div className="doc-template-grid">
                        {group.templates.map((template) => (
                          <button
                            key={template.id}
                            type="button"
                            className="doc-template-card"
                            data-testid="docs-template-card"
                            data-template-id={template.id}
                            data-category={template.category}
                            disabled={creating || !template.markdown}
                            onClick={() => void openTemplate(template)}
                          >
                            <span className="doc-template-icon" aria-hidden>
                              {template.icon}
                            </span>
                            <span className="doc-template-name">{template.name}</span>
                            <span className="doc-template-desc">{template.description}</span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="doc-template-empty">该分类暂无模板</div>
                    )}
                  </section>
                ))
              : null}
          </div>
        </Modal>
      ) : null}

      {renameTarget ? (
        <PromptDialog
          title="重命名文档"
          label="文档标题"
          initialValue={renameTarget.title}
          confirmText="保存"
          onClose={() => setRenameTarget(null)}
          onSubmit={async (value) => {
            if (!value.trim()) return;
            try {
              const response = await patchDoc(renameTarget.id, { title: value.trim() });
              setItems((current) => current.map((entry) => (entry.id === renameTarget.id ? response.item : entry)));
              setSearchHits((current) => current?.map((entry) => (entry.id === renameTarget.id ? response.item : entry)) ?? null);
              setRenameTarget(null);
              notify("已重命名");
            } catch (error) {
              notify(error instanceof Error ? error.message : "重命名失败", "error");
            }
          }}
        />
      ) : null}

      {moveTarget ? (
        <Modal
          title={`移动「${moveTarget.title}」`}
          onClose={() => setMoveTarget(null)}
          footer={
            <button type="button" className="office-btn ghost" onClick={() => setMoveTarget(null)}>
              取消
            </button>
          }
        >
          <div className="doc-move-list">
            <button
              type="button"
              className={`doc-move-item ${!moveTarget.folderId ? "active" : ""}`}
              onClick={async () => {
                try {
                  await patchDoc(moveTarget.id, { folderId: "" });
                  setMoveTarget(null);
                  notify("已移回根目录");
                  await load();
                } catch (error) {
                  notify(error instanceof Error ? error.message : "移动失败", "error");
                }
              }}
            >
              🗂️ 根目录
            </button>
            {folders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                className={`doc-move-item ${moveTarget.folderId === folder.id ? "active" : ""}`}
                onClick={async () => {
                  try {
                    await patchDoc(moveTarget.id, { folderId: folder.id });
                    setMoveTarget(null);
                    notify(`已移动到「${folder.name}」`);
                    await load();
                  } catch (error) {
                    notify(error instanceof Error ? error.message : "移动失败", "error");
                  }
                }}
              >
                📁 {folder.name}
              </button>
            ))}
            {folders.length === 0 ? <p className="doc-dialog-text">还没有文件夹，可先在左侧新建。</p> : null}
          </div>
        </Modal>
      ) : null}

      {deleteTarget ? (
        <ConfirmDialog
          title="彻底删除文档"
          danger
          confirmText="彻底删除"
          message={`确定要彻底删除《${deleteTarget.title}》吗？文档的评论与版本历史会一并删除，无法恢复。`}
          onClose={() => setDeleteTarget(null)}
          onConfirm={async () => {
            try {
              await deleteDocForever(deleteTarget.id);
              setDeleteTarget(null);
              notify("已彻底删除");
              await load();
            } catch (error) {
              notify(error instanceof Error ? error.message : "删除失败", "error");
            }
          }}
        />
      ) : null}

      {folderPrompt ? (
        <PromptDialog
          title={folderPrompt === "create" ? "新建文件夹" : "重命名文件夹"}
          label="文件夹名称"
          initialValue={folderPrompt === "create" ? "" : folderPrompt.name}
          confirmText={folderPrompt === "create" ? "创建" : "保存"}
          onClose={() => setFolderPrompt(null)}
          onSubmit={async (value) => {
            const name = value.trim();
            if (!name) return;
            try {
              if (folderPrompt === "create") {
                const folder = await createOfficeFolder({ name });
                setFolders((current) => [...current, folder].sort((a, b) => a.name.localeCompare(b.name, "zh-CN")));
                setFolderId(folder.id);
                notify("已创建文件夹");
              } else {
                const folder = await renameOfficeFolder(folderPrompt.id, name);
                setFolders((current) => current.map((entry) => (entry.id === folder.id ? folder : entry)));
                notify("已重命名文件夹");
              }
              setFolderPrompt(null);
            } catch (error) {
              notify(error instanceof Error ? error.message : "操作失败", "error");
            }
          }}
        />
      ) : null}

      {deleteFolderTarget ? (
        <ConfirmDialog
          title="删除文件夹"
          confirmText="删除文件夹"
          message={`确定删除文件夹「${deleteFolderTarget.name}」吗？文件夹里的文档会移动到根目录，不会被删除。`}
          onClose={() => setDeleteFolderTarget(null)}
          onConfirm={async () => {
            try {
              await deleteOfficeFolder(deleteFolderTarget.id);
              if (folderId === deleteFolderTarget.id) setFolderId(null);
              setDeleteFolderTarget(null);
              notify("已删除文件夹，文档已移回根目录");
              await load();
            } catch (error) {
              notify(error instanceof Error ? error.message : "删除文件夹失败", "error");
            }
          }}
        />
      ) : null}
    </>
  );
}
