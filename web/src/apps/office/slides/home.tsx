/**
 * 在线演示列表页：搜索、全部/收藏/回收站、文件夹筛选、模板新建、行操作
 * （重命名 / 收藏 / 复制 / 移动 / 回收 / 恢复 / 彻底删除）。
 *
 * 交互原则与飞书演示一致：默认列表轻量刷新，破坏性操作先确认，所有结果用
 * 套件统一的 toast 提示。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listOfficeFolders } from "../api";
import {
  createDeck,
  deleteDeck,
  duplicateDeck,
  fetchDeckList,
  fetchTemplateCatalog,
  importPptxFile,
  importStatsSummary,
  patchDeck,
  restoreDeck,
  trashDeck,
} from "./api";
import {
  OfficeFolderSidebar,
  OfficeHomeEmpty,
  OfficeHomeFrame,
  OfficeHomeSection,
  OfficeHomeTable,
  buildFolderTree,
} from "../home/OfficeHomeFrame";
import type { OfficeHomeProps } from "../surface";
import type { OfficeFolder } from "../types";
import { CONFLICT_NOTICE, isRevisionConflict } from "./revision";
import { groupTemplates, templateGroupTitle } from "./template-catalog";
import type { DeckImportStats, DeckItemSummary, TemplateCategory, TemplateSummary } from "./types";

type View = "all" | "starred" | "recent" | "trash";
type SortMode = "updated" | "title";

const VIEW_LABELS: Record<View, string> = {
  all: "全部演示",
  starred: "我的收藏",
  recent: "最近",
  trash: "回收站",
};

function relativeTime(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  const diff = Date.now() - time;
  const minute = 60_000;
  if (diff < minute) return "刚刚";
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`;
  return new Date(time).toLocaleDateString("zh-CN");
}

interface RenameModalProps {
  title: string;
  initial: string;
  onCancel: () => void;
  onSubmit: (value: string) => void;
}

function RenameModal({ title, initial, onCancel, onSubmit }: RenameModalProps) {
  const [value, setValue] = useState(initial);
  useEffect(() => setValue(initial), [initial]);
  return (
    <div className="office-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}>
      <div className="office-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="office-modal-head">
          <strong>{title}</strong>
          <button type="button" className="office-btn ghost icon" aria-label="关闭" title="关闭" onClick={onCancel}>✕</button>
        </div>
        <form
          className="office-modal-body"
          onSubmit={(event) => {
            event.preventDefault();
            if (value.trim()) onSubmit(value.trim());
          }}
        >
          <div className="office-field">
            <label htmlFor="slides-rename-input">标题</label>
            <input
              id="slides-rename-input"
              className="office-input"
              autoFocus
              value={value}
              maxLength={200}
              onChange={(event) => setValue(event.target.value)}
            />
          </div>
          <div className="office-modal-foot">
            <button type="button" className="office-btn" onClick={onCancel}>取消</button>
            <button type="submit" className="office-btn primary" disabled={!value.trim()}>确定</button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface CreateModalProps {
  templates: TemplateSummary[];
  categories: TemplateCategory[];
  creating: boolean;
  onCancel: () => void;
  onSubmit: (title: string, template?: string) => void;
}

function CreateModal({ templates, categories, creating, onCancel, onSubmit }: CreateModalProps) {
  const groups = useMemo(() => groupTemplates(templates, categories), [templates, categories]);
  const [selected, setSelected] = useState<string | undefined>(templates[0]?.id);
  const [title, setTitle] = useState("");
  const active = templates.find((template) => template.id === selected);
  return (
    <div className="office-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}>
      <div className="office-modal slides-create-modal" role="dialog" aria-modal="true" aria-label="新建演示">
        <div className="office-modal-head">
          <strong>新建演示</strong>
          <span className="office-hint">
            {templates.length} 套模板 · {groups.length} 个分类，选择一套生成带示例内容的多页演示
          </span>
          <button type="button" className="office-btn ghost icon" aria-label="关闭" title="关闭" onClick={onCancel}>✕</button>
        </div>
        <div className="office-modal-body">
          <div className="slides-template-groups" data-testid="slides-template-catalog">
            {groups.map((group) => (
              <section
                key={group.id}
                className="slides-template-group"
                data-testid={`slides-template-category-${group.id}`}
                aria-label={`${group.label}模板`}
              >
                <header className="slides-template-group-head">
                  <strong>{templateGroupTitle(group)}</strong>
                  {group.description && <span className="office-hint">{group.description}</span>}
                </header>
                <div className="slides-template-grid">
                  {group.templates.map((template) => (
                    <button
                      key={template.id}
                      type="button"
                      className={`slides-template-card ${selected === template.id ? "active" : ""}`}
                      title={template.description}
                      data-testid={`slides-template-${template.id}`}
                      data-category={template.category ?? group.id}
                      onClick={() => setSelected(template.id)}
                    >
                      <span className="slides-template-icon" aria-hidden>🖼️</span>
                      <strong>{template.name}</strong>
                      <span>{template.description}</span>
                      <span className="office-hint">{template.slideCount} 页 · {template.theme}</span>
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </div>
          <div className="office-field">
            <label htmlFor="slides-create-title">标题（可选）</label>
            <input
              id="slides-create-title"
              className="office-input"
              value={title}
              placeholder={active ? `${active.name}（默认使用模板名）` : "未命名演示"}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
          <div className="office-modal-foot">
            <button type="button" className="office-btn" onClick={onCancel} disabled={creating}>取消</button>
            <button type="button" className="office-btn" onClick={() => onSubmit(title.trim() || "空白演示", undefined)} disabled={creating}>空白演示</button>
            <button type="button" className="office-btn primary" onClick={() => onSubmit(title.trim(), selected)} disabled={creating || !selected}>
              {creating ? "正在创建…" : "创建演示"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface MoveModalProps {
  folders: OfficeFolder[];
  currentFolderId?: string;
  onCancel: () => void;
  onSubmit: (folderId: string | null) => void;
}

function MoveModal({ folders, currentFolderId, onCancel, onSubmit }: MoveModalProps) {
  const [value, setValue] = useState(currentFolderId ?? "");
  const folderNodes = useMemo(() => buildFolderTree(folders).flat, [folders]);
  return (
    <div className="office-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}>
      <div className="office-modal" role="dialog" aria-modal="true" aria-label="移动到文件夹">
        <div className="office-modal-head">
          <strong>移动到文件夹</strong>
          <button type="button" className="office-btn ghost icon" aria-label="关闭" title="关闭" onClick={onCancel}>✕</button>
        </div>
        <div className="office-modal-body">
          <div className="office-field">
            <label htmlFor="slides-move-select">目标文件夹</label>
            <select id="slides-move-select" className="office-select" value={value} onChange={(event) => setValue(event.target.value)}>
              <option value="">云空间根目录</option>
              {folderNodes.map((node) => (
                <option key={node.folder.id} value={node.folder.id}>{node.pathLabel}</option>
              ))}
            </select>
          </div>
          <div className="office-modal-foot">
            <button type="button" className="office-btn" onClick={onCancel}>取消</button>
            <button type="button" className="office-btn primary" onClick={() => onSubmit(value || null)}>移动</button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function OfficeHome({ onOpen, notify }: OfficeHomeProps) {
  const [items, setItems] = useState<DeckItemSummary[]>([]);
  const [folders, setFolders] = useState<OfficeFolder[]>([]);
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [templateCategories, setTemplateCategories] = useState<TemplateCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [view, setView] = useState<View>("all");
  const [sort, setSort] = useState<SortMode>("updated");
  const [folderFilter, setFolderFilter] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<DeckItemSummary | null>(null);
  const [moveTarget, setMoveTarget] = useState<DeckItemSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeckItemSummary | null>(null);
  const [importing, setImporting] = useState(false);
  const [importFileName, setImportFileName] = useState("");
  const [importWarnings, setImportWarnings] = useState<string[] | null>(null);
  const [importStats, setImportStats] = useState<DeckImportStats | null>(null);
  const [importedDeck, setImportedDeck] = useState<{ id: string; title: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setAppliedSearch(search.trim()), 220);
    return () => clearTimeout(timer);
  }, [search]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [list, folderList] = await Promise.all([
        fetchDeckList({
          trashed: view === "trash",
          q: appliedSearch || undefined,
        }),
        listOfficeFolders().catch(() => [] as OfficeFolder[]),
      ]);
      setItems(list);
      setFolders(folderList);
    } catch (error) {
      notify(error instanceof Error ? error.message : "加载演示列表失败", "error");
    } finally {
      setLoading(false);
    }
  }, [appliedSearch, notify, view]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * 列表页写操作遇到 409（内容已在别处更新）：重新拉取列表并提示；
   * 返回 true 表示已按冲突处理，调用方不再弹原始错误。
   */
  const resolveConflict = useCallback(
    async (error: unknown): Promise<boolean> => {
      if (!isRevisionConflict(error)) return false;
      notify(CONFLICT_NOTICE);
      await load();
      return true;
    },
    [load, notify],
  );

  useEffect(() => {
    fetchTemplateCatalog()
      .then((catalog) => {
        setTemplates(catalog.templates);
        setTemplateCategories(catalog.categories);
      })
      .catch(() => {
        setTemplates([]);
        setTemplateCategories([]);
      });
  }, []);

  const visibleItems = useMemo(() => {
    const filtered = items
      .filter((item) => (view === "starred" ? item.starred : true))
      .filter((item) => (folderFilter && view !== "trash" ? item.folderId === folderFilter : true));
    if (sort === "title") {
      filtered.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
    } else {
      filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
    return view === "recent" ? filtered.slice(0, 20) : filtered;
  }, [folderFilter, items, sort, view]);

  const counts = useMemo(
    () => ({
      all: items.length,
      starred: items.filter((item) => item.starred).length,
    }),
    [items],
  );

  const submitCreate = async (title: string, template?: string) => {
    setCreating(true);
    try {
      const created = await createDeck({
        title: title || undefined,
        template,
        ...(folderFilter && view !== "trash" ? { folderId: folderFilter } : {}),
      });
      notify("演示已创建");
      setCreateOpen(false);
      if (created.id) onOpen(created.id);
      else await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : "创建失败", "error");
    } finally {
      setCreating(false);
    }
  };

  const toggleStar = async (item: DeckItemSummary) => {
    try {
      await patchDeck(item.id, { starred: !item.starred, expectedRevision: item.revision });
      setItems((current) => current.map((entry) => (entry.id === item.id ? { ...entry, starred: !item.starred } : entry)));
    } catch (error) {
      if (await resolveConflict(error)) return;
      notify(error instanceof Error ? error.message : "操作失败", "error");
    }
  };

  const rename = async (item: DeckItemSummary, title: string) => {
    try {
      await patchDeck(item.id, { title, expectedRevision: item.revision });
      setItems((current) => current.map((entry) => (entry.id === item.id ? { ...entry, title } : entry)));
      setRenameTarget(null);
      notify("已重命名");
    } catch (error) {
      if (await resolveConflict(error)) return;
      notify(error instanceof Error ? error.message : "重命名失败", "error");
    }
  };

  const move = async (item: DeckItemSummary, folderId: string | null) => {
    try {
      await patchDeck(item.id, { folderId, expectedRevision: item.revision });
      setMoveTarget(null);
      notify(folderId ? "已移动到文件夹" : "已移回根目录");
      await load();
    } catch (error) {
      if (await resolveConflict(error)) return;
      notify(error instanceof Error ? error.message : "移动失败", "error");
    }
  };

  const duplicate = async (item: DeckItemSummary) => {
    try {
      const copy = await duplicateDeck(item.id, item.revision);
      notify(`已复制为「${copy.item?.title ?? "副本"}」`);
      await load();
    } catch (error) {
      if (await resolveConflict(error)) return;
      notify(error instanceof Error ? error.message : "复制失败", "error");
    }
  };

  const trash = async (item: DeckItemSummary) => {
    try {
      await trashDeck(item.id, item.revision);
      notify("已移入回收站");
      await load();
    } catch (error) {
      if (await resolveConflict(error)) return;
      notify(error instanceof Error ? error.message : "移入回收站失败", "error");
    }
  };

  const restore = async (item: DeckItemSummary) => {
    try {
      await restoreDeck(item.id, item.revision);
      notify("已恢复");
      await load();
    } catch (error) {
      if (await resolveConflict(error)) return;
      notify(error instanceof Error ? error.message : "恢复失败", "error");
    }
  };

  const removePermanently = async (item: DeckItemSummary) => {
    try {
      await deleteDeck(item.id, true, item.revision);
      setDeleteTarget(null);
      notify("已彻底删除");
      await load();
    } catch (error) {
      if (await resolveConflict(error)) return;
      notify(error instanceof Error ? error.message : "删除失败", "error");
    }
  };

  const importPptx = async (file: File) => {
    setImporting(true);
    setImportFileName(file.name);
    setImportedDeck(null);
    setImportWarnings(null);
    setImportStats(null);
    try {
      const result = await importPptxFile(file, {
        ...(folderFilter && view !== "trash" ? { folderId: folderFilter } : {}),
      });
      const pages = result.deck?.slides?.length ?? Number(result.item?.meta?.slides ?? 0);
      const restored = importStatsSummary(result.stats);
      notify(`已导入「${result.item?.title ?? file.name}」${pages ? `，共 ${pages} 页` : ""}${restored ? `（${restored}）` : ""}`);
      setImportedDeck({ id: result.id, title: result.item?.title ?? "" });
      setImportStats(result.stats ?? null);
      if (result.warnings?.length) {
        setImportWarnings(result.warnings);
      } else {
        onOpen(result.id);
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : "导入 PPTX 失败", "error");
    } finally {
      setImporting(false);
      setImportFileName("");
      if (importInputRef.current) importInputRef.current.value = "";
    }
  };

  const closeImportWarnings = (open: boolean) => {
    const target = importedDeck;
    setImportWarnings(null);
    setImportStats(null);
    setImportedDeck(null);
    if (open && target) onOpen(target.id);
    else void load();
  };

  return (
    <>
      <OfficeHomeFrame
        testId="slides-home"
        title="演示"
        meta={loading ? "加载中…" : `${view === "trash" ? items.length : counts.all} 份`}
        toolbar={
          <>
            <input
              ref={importInputRef}
              type="file"
              accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
              className="slides-import-input"
              data-testid="slides-import-input"
              aria-label="选择要导入的 PPTX 文件"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void importPptx(file);
              }}
            />
            <input
              className="office-search"
              type="search"
              placeholder="搜索演示标题或幻灯片正文…"
              aria-label="搜索演示"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <select
              className="office-select"
              value={sort}
              onChange={(event) => setSort(event.target.value as SortMode)}
              aria-label="排序方式"
              title="排序方式"
            >
              <option value="updated">最近更新</option>
              <option value="title">标题排序</option>
            </select>
            <button
              type="button"
              className="office-btn"
              data-testid="slides-import"
              title="从本地导入 PPTX（≤15MB、≤60 页；还原切换/动画/分节）"
              onClick={() => importInputRef.current?.click()}
              disabled={importing}
            >
              {importing ? "导入中…" : "📥 导入"}
            </button>
            <button
              type="button"
              className="office-btn primary"
              data-testid="slides-new"
              title="新建演示"
              onClick={() => setCreateOpen(true)}
            >
              ＋ 新建
            </button>
          </>
        }
        cards={[
          {
            id: "new",
            icon: "🖼️",
            label: "新建空白演示",
            hint: "一键进入幻灯片画布",
            testId: "slides-card-new",
            disabled: creating,
            onClick: () => void submitCreate("未命名演示", undefined),
          },
          {
            id: "template",
            icon: "🧩",
            label: "从模板新建",
            hint: templates.length ? `${templates.length} 套主题模板` : "版式模板",
            testId: "slides-card-template",
            onClick: () => setCreateOpen(true),
          },
          {
            id: "import",
            icon: "📥",
            label: "导入 PPTX",
            hint: "本地解析，不上传",
            testId: "slides-card-import",
            disabled: importing,
            onClick: () => importInputRef.current?.click(),
          },
          {
            id: "trash",
            icon: "🗑️",
            label: "回收站",
            hint: "删除后可恢复",
            testId: "slides-card-trash",
            onClick: () => {
              setView("trash");
              setItems([]);
            },
          },
        ]}
        sidebar={
          <OfficeFolderSidebar
            folders={folders}
            activeFolderId={folderFilter}
            allLabel="全部演示"
            onSelectFolder={setFolderFilter}
            onFoldersChange={setFolders}
            onAfterDelete={() => void load()}
            notify={notify}
          />
        }
      >
        {importing && (
          <div className="slides-import-status" data-testid="slides-import-status" role="status">
            <span className="office-spinner" aria-hidden />
            正在读取并解析 {importFileName || "PPTX"}（本地解析，不会上传到第三方）…
          </div>
        )}

        <OfficeHomeSection
          lead={
            <div className="slides-view-tabs" role="tablist" aria-label="演示视图">
              {(Object.keys(VIEW_LABELS) as View[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={view === key}
                  className={`office-chip ${view === key ? "active" : ""}`}
                  onClick={() => {
                    setView(key);
                    setItems([]);
                  }}
                >
                  {VIEW_LABELS[key]}
                  {key === "all" && !loading && view !== "trash" && (
                    <span className="slides-chip-count">{counts.all}</span>
                  )}
                  {key === "starred" && <span className="slides-chip-count">{counts.starred}</span>}
                </button>
              ))}
              <button
                type="button"
                className="office-btn ghost"
                title="刷新列表"
                aria-label="刷新列表"
                onClick={() => void load()}
              >
                ⟳
              </button>
            </div>
          }
          extra={search ? `搜索「${search}」` : `${visibleItems.length} 份`}
        >
          {loading ? (
            <div className="office-loading" role="status">
              <span className="office-spinner" aria-hidden /> 正在加载演示…
            </div>
          ) : visibleItems.length === 0 ? (
            <OfficeHomeEmpty
              icon="🖼️"
              title={
                view === "trash" ? "回收站是空的" : search ? "没有找到匹配的演示" : "还没有演示"
              }
              hint={
                view === "trash"
                  ? "移入回收站的演示会出现在这里，可以恢复或彻底删除。"
                  : "从模板新建一份，或者导入现有的 PPTX。"
              }
              action={
                view !== "trash" ? (
                  <button type="button" className="office-btn primary" onClick={() => setCreateOpen(true)}>
                    ＋ 新建第一份演示
                  </button>
                ) : undefined
              }
            />
          ) : (
            <OfficeHomeTable columns={["标题", "页数", "修改时间", ""]}>
              {visibleItems.map((item) => {
                const meta = item.meta ?? {};
                const pages = typeof meta.slides === "number" ? meta.slides : 0;
                const theme = typeof meta.theme === "string" ? meta.theme : "";
                const folder = folders.find((entry) => entry.id === item.folderId);
                return (
                  <div
                    key={item.id}
                    className="oh-row"
                    data-testid="slides-row"
                    data-id={item.id}
                    role="row"
                    tabIndex={0}
                    onClick={() => onOpen(item.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") onOpen(item.id);
                    }}
                  >
                    <span className="oh-cell oh-cell-title">
                      <span className="oh-cell-icon" aria-hidden>
                        🖼️
                      </span>
                      <span className="oh-cell-name">{item.title}</span>
                      {item.starred ? (
                        <span className="office-star" title="已收藏">
                          ★
                        </span>
                      ) : null}
                      {theme ? <span className="oh-cell-tag">{theme}</span> : null}
                    </span>
                    <span className="oh-cell">{pages ? `${pages} 页` : "—"}</span>
                    <span className="oh-cell" title={item.updatedAt}>
                      {relativeTime(item.updatedAt)}
                    </span>
                    <span className="oh-row-ops" onClick={(event) => event.stopPropagation()}>
                      {view === "trash" ? (
                        <>
                          <button type="button" className="oh-op" title="恢复" aria-label="恢复" onClick={() => void restore(item)}>
                            ↩
                          </button>
                          <button type="button" className="oh-op danger" title="彻底删除" aria-label="彻底删除" onClick={() => setDeleteTarget(item)}>
                            🗑
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="oh-op"
                            title={item.starred ? "取消收藏" : "收藏"}
                            aria-label={item.starred ? "取消收藏" : "收藏"}
                            onClick={() => void toggleStar(item)}
                          >
                            {item.starred ? "★" : "☆"}
                          </button>
                          <button type="button" className="oh-op" title="重命名" aria-label="重命名" onClick={() => setRenameTarget(item)}>
                            ✎
                          </button>
                          <button type="button" className="oh-op" title="复制" aria-label="复制" onClick={() => void duplicate(item)}>
                            ⧉
                          </button>
                          <button type="button" className="oh-op" title="移动到文件夹" aria-label="移动到文件夹" onClick={() => setMoveTarget(item)}>
                            📁
                          </button>
                          <button type="button" className="oh-op danger" title="移入回收站" aria-label="移入回收站" onClick={() => void trash(item)}>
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

      {createOpen && (
        <CreateModal
          templates={templates}
          categories={templateCategories}
          creating={creating}
          onCancel={() => setCreateOpen(false)}
          onSubmit={(title, template) => void submitCreate(title, template)}
        />
      )}
      {renameTarget && (
        <RenameModal
          title="重命名演示"
          initial={renameTarget.title}
          onCancel={() => setRenameTarget(null)}
          onSubmit={(value) => void rename(renameTarget, value)}
        />
      )}
      {moveTarget && (
        <MoveModal
          folders={folders}
          currentFolderId={moveTarget.folderId}
          onCancel={() => setMoveTarget(null)}
          onSubmit={(folderId) => void move(moveTarget, folderId)}
        />
      )}
      {deleteTarget && (
        <div className="office-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setDeleteTarget(null)}>
          <div className="office-modal" role="dialog" aria-modal="true" aria-label="彻底删除演示">
            <div className="office-modal-head">
              <strong>彻底删除演示？</strong>
              <button type="button" className="office-btn ghost icon" aria-label="关闭" title="关闭" onClick={() => setDeleteTarget(null)}>✕</button>
            </div>
            <div className="office-modal-body">
              <p className="office-hint">「{deleteTarget.title}」将被永久删除，无法恢复。</p>
              <div className="office-modal-foot">
                <button type="button" className="office-btn" onClick={() => setDeleteTarget(null)}>取消</button>
                <button type="button" className="office-btn danger" onClick={() => void removePermanently(deleteTarget)}>彻底删除</button>
              </div>
            </div>
          </div>
        </div>
      )}
      {importWarnings && importedDeck && (
        <div
          className="office-modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeImportWarnings(false);
          }}
        >
          <div
            className="office-modal slides-import-modal"
            role="dialog"
            aria-modal="true"
            aria-label="PPTX 导入提示"
            data-testid="slides-import-warnings"
          >
            <div className="office-modal-head">
              <strong>「{importedDeck.title}」导入完成</strong>
              <span className="office-hint">{importWarnings.length} 条提示</span>
              <button type="button" className="office-btn ghost icon" aria-label="关闭" title="关闭" onClick={() => closeImportWarnings(false)}>
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <p className="office-hint slides-import-warning-intro">
                PPTX 导入会还原文本、形状、图片、背景、表格/图表、演讲者备注，以及切换、元素动画与分节；以下内容未能完整支持，已跳过或降级处理。你可以打开后继续在编辑器里补充。
              </p>
              {importStats && (
                <p className="slides-import-stats" data-testid="slides-import-stats">
                  已还原：{importStatsSummary(importStats)}
                </p>
              )}
              <ul className="slides-import-warning-list">
                {importWarnings.map((warning, index) => (
                  <li key={`${index}-${warning}`} data-testid="slides-import-warning">
                    {warning}
                  </li>
                ))}
              </ul>
              <div className="office-modal-foot">
                <button type="button" className="office-btn" onClick={() => closeImportWarnings(false)}>
                  留在列表
                </button>
                <button type="button" className="office-btn primary" onClick={() => closeImportWarnings(true)}>
                  打开演示
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
