/**
 * 在线表格 — 列表页（对标飞书表格首页）。
 *
 * 支持搜索、全部/收藏/回收站、文件夹筛选、四种模板新建，以及重命名 / 收藏 /
 * 复制 / 移动 / 回收站 / 恢复 / 彻底删除等行操作。所有请求走 sheets/api.ts。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listOfficeFolders } from "../api";
import type { OfficeFolder } from "../types";
import {
  OfficeHomeEmpty,
  OfficeHomeFrame,
  OfficeHomeSection,
  OfficeHomeTable,
} from "../home/OfficeHomeFrame";
import type { OfficeHomeProps } from "../surface";
import {
  createSheetItem,
  deleteSheetItemForever,
  duplicateSheetItem,
  listSheetItems,
  patchSheetItem,
  restoreSheetItem,
  trashSheetItem,
} from "./api";
import { REVISION_CONFLICT_NOTICE, isRevisionConflictError } from "./revision";
import type { SheetItemSummary } from "./types";

type HomeTab = "all" | "starred" | "trash";

const TABS: Array<{ id: HomeTab; label: string; icon: string }> = [
  { id: "all", label: "全部表格", icon: "▦" },
  { id: "starred", label: "收藏", icon: "★" },
  { id: "trash", label: "回收站", icon: "♻" },
];

interface TemplateDef {
  id: string;
  name: string;
  title: string;
  description: string;
  icon: string;
  accent: string;
}

const TEMPLATES: TemplateDef[] = [
  { id: "blank", name: "空白表格", title: "未命名表格", description: "从零开始，默认 200 行 × 26 列", icon: "▦", accent: "#00b96b" },
  { id: "budget", name: "预算表", title: "预算表", description: "预算 / 实际 / 差额 / 执行率，含公式", icon: "💰", accent: "#3f7fd4" },
  { id: "project", name: "项目管理", title: "项目管理", description: "任务、负责人、状态、进度与截止日期", icon: "🗂️", accent: "#b9772c" },
  { id: "pivot", name: "数据透视素材", title: "数据透视素材", description: "带公式的明细数据 + 透视汇总工作表", icon: "📈", accent: "#8a5fd0" },
];

function relativeTime(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  const diff = Date.now() - time;
  const minute = 60_000;
  if (diff < minute) return "刚刚";
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`;
  if (diff < 7 * 24 * 60 * minute) return `${Math.floor(diff / (24 * 60 * minute))} 天前`;
  return new Date(time).toLocaleDateString("zh-CN");
}

function metaText(item: SheetItemSummary): string {
  const sheets = item.meta?.sheets;
  const cells = item.meta?.cells;
  const parts: string[] = [];
  if (typeof sheets === "number") parts.push(`${sheets} 个工作表`);
  if (typeof cells === "number") parts.push(`${cells} 个单元格`);
  if (item.preview) parts.push(item.preview);
  return parts.join(" · ") || "空白表格";
}

export function OfficeHome({ onOpen, notify }: OfficeHomeProps) {
  const [items, setItems] = useState<SheetItemSummary[]>([]);
  const [folders, setFolders] = useState<OfficeFolder[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<HomeTab>("all");
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [folderId, setFolderId] = useState("");
  const [templateOpen, setTemplateOpen] = useState(false);
  const [creating, setCreating] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<SheetItemSummary | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [moveTarget, setMoveTarget] = useState<SheetItemSummary | null>(null);
  const [moveFolder, setMoveFolder] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setAppliedQuery(query.trim()), 220);
    return () => clearTimeout(timer);
  }, [query]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listSheetItems({
        trashed: tab === "trash",
        starred: tab === "starred",
        folderId: folderId || undefined,
        query: appliedQuery || undefined,
      });
      if (mounted.current) setItems(list);
    } catch (error) {
      if (mounted.current) notify(error instanceof Error ? error.message : "加载表格失败", "error");
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [tab, starredKey(tab), folderId, appliedQuery, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    listOfficeFolders()
      .then((list) => {
        if (mounted.current) setFolders(list);
      })
      .catch(() => {
        /* 文件夹加载失败不影响表格列表 */
      });
  }, []);

  const folderName = useMemo(() => {
    const map = new Map(folders.map((folder) => [folder.id, folder.name]));
    return (id?: string): string => (id ? map.get(id) ?? "未知文件夹" : "");
  }, [folders]);

  const createFromTemplate = async (template: TemplateDef) => {
    if (creating) return;
    setCreating(template.id);
    try {
      const item = await createSheetItem({
        title: template.title,
        ...(template.id !== "blank" ? { template: template.id } : {}),
        ...(folderId ? { folderId } : {}),
      });
      setTemplateOpen(false);
      notify(`已新建「${item.title}」`);
      onOpen(item.id);
    } catch (error) {
      notify(error instanceof Error ? error.message : "新建表格失败", "error");
    } finally {
      if (mounted.current) setCreating(null);
    }
  };

  const runItemAction = async (item: SheetItemSummary, action: () => Promise<unknown>, success: string) => {
    setBusyId(item.id);
    try {
      await action();
      notify(success);
      await load();
    } catch (error) {
      if (isRevisionConflictError(error)) {
        // 列表上的写请求同样带 expectedRevision：版本过期时刷新列表并提示，而不是静默覆盖。
        notify(REVISION_CONFLICT_NOTICE, "error");
        await load();
      } else {
        notify(error instanceof Error ? error.message : "操作失败", "error");
      }
    } finally {
      if (mounted.current) setBusyId(null);
    }
  };

  const confirmRename = async () => {
    if (!renameTarget) return;
    const title = renameValue.trim();
    if (!title) {
      notify("标题不能为空", "error");
      return;
    }
    await runItemAction(renameTarget, () => patchSheetItem(renameTarget.id, { title }, renameTarget.revision), "已重命名");
    setRenameTarget(null);
  };

  const confirmMove = async () => {
    if (!moveTarget) return;
    await runItemAction(
      moveTarget,
      () => patchSheetItem(moveTarget.id, { folderId: moveFolder || null }, moveTarget.revision),
      moveFolder ? "已移动到文件夹" : "已移回根目录",
    );
    setMoveTarget(null);
  };

  const closePanels = useCallback(() => {
    setTemplateOpen(false);
    setRenameTarget(null);
    setMoveTarget(null);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closePanels();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closePanels]);

  return (
    <>
      <OfficeHomeFrame
        title="表格"
        meta={loading ? "加载中…" : `${items.length} 个`}
        toolbar={
          <>
            <input
              className="office-search sh-home-search"
              type="search"
              value={query}
              placeholder="搜索标题或单元格内容…"
              aria-label="搜索表格"
              onChange={(event) => setQuery(event.target.value)}
            />
            <select
              className="office-select"
              value={folderId}
              onChange={(event) => setFolderId(event.target.value)}
              aria-label="按文件夹筛选"
              title="按文件夹筛选"
            >
              <option value="">全部文件夹</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="office-btn primary"
              data-testid="sheets-new"
              onClick={() => setTemplateOpen(true)}
              title="新建表格（可选模板）"
            >
              ＋ 新建
            </button>
          </>
        }
        cards={[
          {
            id: "new",
            icon: "📊",
            label: "新建表格",
            hint: "空白工作表",
            testId: "sheets-card-new",
            onClick: () => setTemplateOpen(true),
          },
          {
            id: "template",
            icon: "🧩",
            label: "从模板新建",
            hint: `${TEMPLATES.length} 套模板`,
            testId: "sheets-card-template",
            onClick: () => setTemplateOpen(true),
          },
          {
            id: "starred",
            icon: "⭐",
            label: "我的收藏",
            hint: "星标过的表格",
            testId: "sheets-card-starred",
            onClick: () => setTab("starred"),
          },
          {
            id: "trash",
            icon: "🗑️",
            label: "回收站",
            hint: "删除后可恢复",
            testId: "sheets-card-trash",
            onClick: () => setTab("trash"),
          },
        ]}
        sidebar={
          <div className="oh-side-group">
            <div className="oh-side-head">
              <span>我的文件夹</span>
            </div>
            <button
              type="button"
              className={`oh-side-item ${folderId === "" ? "active" : ""}`}
              onClick={() => setFolderId("")}
            >
              <span className="oh-side-ico" aria-hidden>
                🗂️
              </span>
              <span className="oh-side-name">全部文件夹</span>
            </button>
            {folders.map((folder) => (
              <button
                key={folder.id}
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
            ))}
            {folders.length === 0 ? <div className="oh-side-empty">还没有文件夹</div> : null}
          </div>
        }
      >
        <OfficeHomeSection
          lead={
            <div className="sh-home-tabs" role="tablist" aria-label="表格分类">
              {TABS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === entry.id}
                  className={`sh-home-tab ${tab === entry.id ? "active" : ""}`}
                  onClick={() => setTab(entry.id)}
                >
                  <span aria-hidden>{entry.icon}</span>
                  {entry.label}
                </button>
              ))}
            </div>
          }
          extra={appliedQuery ? `搜索「${appliedQuery}」` : `${items.length} 个`}
        >
          {loading ? (
            <div className="office-loading" role="status">
              <span className="office-spinner" aria-hidden />
              正在加载表格…
            </div>
          ) : items.length === 0 ? (
            <OfficeHomeEmpty
              icon={tab === "trash" ? "♻" : "📊"}
              title={
                appliedQuery
                  ? `没有找到与「${appliedQuery}」匹配的表格`
                  : tab === "trash"
                    ? "回收站是空的"
                    : tab === "starred"
                      ? "还没有收藏的表格"
                      : "还没有表格"
              }
              hint={
                tab === "trash"
                  ? "删除的表格会在这里保留，可随时恢复。"
                  : "从空白表或模板开始，也可以让 Heron Agent 帮你建表并写入数据。"
              }
              action={
                tab === "all" && !appliedQuery ? (
                  <button type="button" className="office-btn primary" onClick={() => setTemplateOpen(true)}>
                    ＋ 新建第一张表格
                  </button>
                ) : undefined
              }
            />
          ) : (
            <OfficeHomeTable columns={["标题", "文件夹", "修改时间", ""]}>
              {items.map((item) => (
                <div
                  key={item.id}
                  className="oh-row"
                  role="row"
                  tabIndex={0}
                  data-testid="sheets-row"
                  data-id={item.id}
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
                      {item.icon ?? "📊"}
                    </span>
                    <span className="oh-cell-name">{item.title}</span>
                    {item.starred ? (
                      <span className="office-star" title="已收藏">
                        ★
                      </span>
                    ) : null}
                  </span>
                  <span className="oh-cell">{item.folderId ? folderName(item.folderId) : "—"}</span>
                  <span className="oh-cell" title={item.updatedAt}>
                    {relativeTime(item.updatedAt)}
                  </span>
                  <span className="oh-row-ops" onClick={(event) => event.stopPropagation()}>
                    {tab !== "trash" ? (
                      <>
                        <button
                          type="button"
                          className="oh-op"
                          title={item.starred ? "取消收藏" : "收藏"}
                          aria-label={item.starred ? "取消收藏" : "收藏"}
                          disabled={busyId === item.id}
                          onClick={() =>
                            void runItemAction(
                              item,
                              () => patchSheetItem(item.id, { starred: !item.starred }, item.revision),
                              item.starred ? "已取消收藏" : "已收藏",
                            )
                          }
                        >
                          {item.starred ? "★" : "☆"}
                        </button>
                        <button
                          type="button"
                          className="oh-op"
                          title="重命名"
                          aria-label="重命名"
                          disabled={busyId === item.id}
                          onClick={() => {
                            setRenameTarget(item);
                            setRenameValue(item.title);
                          }}
                        >
                          ✎
                        </button>
                        <button
                          type="button"
                          className="oh-op"
                          title="复制表格"
                          aria-label="复制表格"
                          disabled={busyId === item.id}
                          onClick={() => void runItemAction(item, () => duplicateSheetItem(item.id), "已复制为副本")}
                        >
                          ⧉
                        </button>
                        <button
                          type="button"
                          className="oh-op"
                          title="移动到文件夹"
                          aria-label="移动到文件夹"
                          disabled={busyId === item.id}
                          onClick={() => {
                            setMoveTarget(item);
                            setMoveFolder(item.folderId ?? "");
                          }}
                        >
                          ⇥
                        </button>
                        <button
                          type="button"
                          className="oh-op danger"
                          title="移入回收站"
                          aria-label="移入回收站"
                          disabled={busyId === item.id}
                          onClick={() => void runItemAction(item, () => trashSheetItem(item.id, item.revision), "已移入回收站")}
                        >
                          🗑
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="oh-op"
                          title="恢复"
                          aria-label="恢复表格"
                          disabled={busyId === item.id}
                          onClick={() => void runItemAction(item, () => restoreSheetItem(item.id, item.revision), "已恢复")}
                        >
                          ↺
                        </button>
                        <button
                          type="button"
                          className="oh-op danger"
                          title="彻底删除"
                          aria-label="彻底删除"
                          disabled={busyId === item.id}
                          onClick={() => {
                            if (window.confirm(`彻底删除「${item.title}」？此操作不可恢复。`)) {
                              void runItemAction(item, () => deleteSheetItemForever(item.id, item.revision), "已彻底删除");
                            }
                          }}
                        >
                          ✕
                        </button>
                      </>
                    )}
                  </span>
                </div>
              ))}
            </OfficeHomeTable>
          )}
        </OfficeHomeSection>
      </OfficeHomeFrame>

      {templateOpen && (
        <div className="office-modal-backdrop" role="dialog" aria-modal="true" aria-label="选择表格模板" onClick={() => setTemplateOpen(false)}>
          <div className="office-modal sh-template-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>新建表格</strong>
              <button type="button" className="office-btn ghost icon" onClick={() => setTemplateOpen(false)} aria-label="关闭">
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <div className="sh-template-grid" data-testid="sheets-templates">
                {TEMPLATES.map((template) => (
                  <button
                    key={template.id}
                    type="button"
                    className="sh-template-card"
                    data-testid={`sheets-template-${template.id}`}
                    style={{ ["--sh-template-accent" as string]: template.accent }}
                    disabled={creating !== null}
                    onClick={() => void createFromTemplate(template)}
                  >
                    <span className="sh-template-icon" aria-hidden>
                      {template.icon}
                    </span>
                    <span className="sh-template-name">
                      {template.name}
                      {creating === template.id && <span className="office-spinner sh-inline-spinner" aria-hidden />}
                    </span>
                    <span className="sh-template-desc">{template.description}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="office-modal-foot">
              <span className="office-hint">新建后可直接编辑；所有改动自动保存。</span>
            </div>
          </div>
        </div>
      )}

      {renameTarget && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="重命名表格"
          onClick={() => setRenameTarget(null)}
        >
          <div className="office-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>重命名表格</strong>
            </div>
            <div className="office-modal-body">
              <div className="office-field">
                <label htmlFor="sh-rename-input">标题</label>
                <input
                  id="sh-rename-input"
                  className="office-input"
                  autoFocus
                  value={renameValue}
                  maxLength={200}
                  onChange={(event) => setRenameValue(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void confirmRename();
                    if (event.key === "Escape") setRenameTarget(null);
                  }}
                />
              </div>
            </div>
            <div className="office-modal-foot">
              <button type="button" className="office-btn" onClick={() => setRenameTarget(null)}>
                取消
              </button>
              <button type="button" className="office-btn primary" onClick={() => void confirmRename()}>
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {moveTarget && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="移动表格"
          onClick={() => setMoveTarget(null)}
        >
          <div className="office-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>移动「{moveTarget.title}」</strong>
            </div>
            <div className="office-modal-body">
              <div className="office-field">
                <label htmlFor="sh-move-select">目标文件夹</label>
                <select
                  id="sh-move-select"
                  className="office-select"
                  value={moveFolder}
                  onChange={(event) => setMoveFolder(event.target.value)}
                >
                  <option value="">根目录</option>
                  {folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="office-modal-foot">
              <button type="button" className="office-btn" onClick={() => setMoveTarget(null)}>
                取消
              </button>
              <button type="button" className="office-btn primary" onClick={() => void confirmMove()}>
                移动
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** 依赖数组用的小工具：让 load 只依赖 tab 的字符串值。 */
function starredKey(tab: HomeTab): string {
  return tab === "starred" ? "starred" : "";
}
