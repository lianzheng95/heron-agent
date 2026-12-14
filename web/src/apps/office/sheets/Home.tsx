/**
 * 在线表格 — 列表页（对标飞书电子表格首页）。
 *
 * 支持搜索、全部/收藏/最近/回收站、嵌套云空间文件夹管理、10 套模板新建、
 * 本地 Excel (.xlsx) / CSV / TSV 导入，以及重命名 / 收藏 / 复制 / 移动 /
 * 回收站 / 恢复 / 彻底删除等完整操作。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listOfficeFolders } from "../api";
import type { OfficeFolder } from "../types";
import {
  OfficeFolderSidebar,
  OfficeHomeEmpty,
  OfficeHomeFrame,
  OfficeHomeSection,
  OfficeHomeTable,
  buildFolderTree,
} from "../home/OfficeHomeFrame";
import type { OfficeHomeProps } from "../surface";
import {
  createSheetItem,
  deleteSheetItemForever,
  duplicateSheetItem,
  importSheetFile,
  listSheetItems,
  patchSheetItem,
  restoreSheetItem,
  trashSheetItem,
} from "./api";
import { REVISION_CONFLICT_NOTICE, isRevisionConflictError } from "./revision";
import type { SheetItemSummary } from "./types";

type HomeTab = "all" | "starred" | "recent" | "trash";
type SortMode = "updated" | "title";

const TABS: Array<{ id: HomeTab; label: string }> = [
  { id: "all", label: "全部表格" },
  { id: "starred", label: "我的收藏" },
  { id: "recent", label: "最近" },
  { id: "trash", label: "回收站" },
];

interface TemplateDef {
  id: string;
  category: string;
  name: string;
  title: string;
  description: string;
  icon: string;
  accent: string;
}

const TEMPLATES: TemplateDef[] = [
  { id: "blank", category: "基础", name: "空白表格", title: "未命名表格", description: "从零开始，默认 200 行 × 26 列", icon: "▦", accent: "#00b96b" },
  { id: "budget", category: "财务与费用", name: "月度预算表", title: "预算表", description: "预算 / 实际 / 差额 / 执行率，含汇总公式", icon: "💰", accent: "#3f7fd4" },
  { id: "expense", category: "财务与费用", name: "费用报销明细", title: "费用报销明细", description: "差旅/采购含税金额、税额与不含税自动核算", icon: "🧾", accent: "#2563eb" },
  { id: "project", category: "项目与目标", name: "项目管理排期", title: "项目管理", description: "任务、负责人、状态、优先级、进度与截止日期", icon: "🗂️", accent: "#b9772c" },
  { id: "okr", category: "项目与目标", name: "OKR 目标追踪", title: "OKR目标追踪", description: "目标 O、关键结果 KR、达成率公式与信心指数", icon: "🎯", accent: "#0d9488" },
  { id: "pivot", category: "销售与分析", name: "销售明细与透视分析", title: "数据透视素材", description: "双工作表：区域产品销售明细 + SUMIF 汇总分析", icon: "📈", accent: "#8a5fd0" },
  { id: "crm", category: "销售与分析", name: "销售客户漏斗", title: "销售客户漏斗", description: "商机阶段、预计签约额、赢单概率与加权金额", icon: "🤝", accent: "#7c3aed" },
  { id: "inventory", category: "运营与人事", name: "库存进销存台账", title: "库存进销存台账", description: "期初/入库/出库自动结存 + IF 安全库存预警", icon: "📦", accent: "#d97706" },
  { id: "attendance", category: "运营与人事", name: "团队考勤统计", title: "团队考勤统计", description: "应出勤、实出勤、请假、加班与团队出勤率", icon: "📅", accent: "#059669" },
  { id: "kpi", category: "运营与人事", name: "绩效考核评分表", title: "绩效考核表", description: "考核维度权重、自评/主管评分与加权总分", icon: "🏆", accent: "#e11d48" },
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

export function OfficeHome({ onOpen, notify }: OfficeHomeProps) {
  const [items, setItems] = useState<SheetItemSummary[]>([]);
  const [folders, setFolders] = useState<OfficeFolder[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<HomeTab>("all");
  const [sort, setSort] = useState<SortMode>("updated");
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [folderId, setFolderId] = useState<string | null>(null);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [creating, setCreating] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [renameTarget, setRenameTarget] = useState<SheetItemSummary | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [moveTarget, setMoveTarget] = useState<SheetItemSummary | null>(null);
  const [moveFolder, setMoveFolder] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<SheetItemSummary | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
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
        folderId: folderId && tab !== "trash" ? folderId : undefined,
        query: appliedQuery || undefined,
      });
      if (mounted.current) setItems(list);
    } catch (error) {
      if (mounted.current) notify(error instanceof Error ? error.message : "加载表格失败", "error");
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [tab, folderId, appliedQuery, notify]);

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

  const displayedItems = useMemo(() => {
    const copy = [...items];
    if (sort === "title") {
      copy.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
    } else {
      copy.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
    return tab === "recent" ? copy.slice(0, 20) : copy;
  }, [items, sort, tab]);

  const folderTree = useMemo(() => buildFolderTree(folders), [folders]);

  const folderName = useMemo(() => {
    const map = new Map(folderTree.flat.map((node) => [node.folder.id, node.pathLabel]));
    return (id?: string): string => (id ? map.get(id) ?? "未知文件夹" : "");
  }, [folderTree]);

  const createFromTemplate = async (template: TemplateDef) => {
    if (creating) return;
    setCreating(template.id);
    try {
      const item = await createSheetItem({
        title: template.title,
        ...(template.id !== "blank" ? { template: template.id } : {}),
        ...(folderId && tab !== "trash" ? { folderId } : {}),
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

  const handleImportSheet = async (file: File) => {
    if (importing) return;
    setImporting(true);
    try {
      const targetFolder = folderId && tab !== "trash" ? folderId : undefined;
      const baseTitle = file.name.replace(/\.(xlsx|csv|tsv)$/i, "").trim().slice(0, 160) || "导入表格";
      if (/\.xlsx$/i.test(file.name)) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
          reader.onerror = () => reject(reader.error ?? new Error("读取 Excel 文件失败"));
          reader.readAsDataURL(file);
        });
        const comma = dataUrl.indexOf(",");
        const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
        const res = await importSheetFile({ xlsxBase64: base64, title: baseTitle, folderId: targetFolder });
        const warnText = res.warnings?.length ? `（${res.warnings.length} 项提示）` : "";
        notify(`已导入 Excel《${res.item.title}》，共 ${res.sheets} 个工作表${warnText}`);
        onOpen(res.id);
      } else {
        const text = await file.text();
        const csvText = /\.tsv$/i.test(file.name)
          ? text
              .split(/\r?\n/)
              .map((line) =>
                line
                  .split("\t")
                  .map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell))
                  .join(","),
              )
              .join("\n")
          : text;
        const res = await importSheetFile({ csv: csvText, title: baseTitle, folderId: targetFolder });
        notify(`已导入《${res.item.title}》`);
        onOpen(res.id);
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : "导入表格失败", "error");
    } finally {
      if (mounted.current) setImporting(false);
      if (importInputRef.current) importInputRef.current.value = "";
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
    setDeleteTarget(null);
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
        testId="sheets-home"
        title="表格"
        meta={loading ? "加载中…" : `${displayedItems.length} 个`}
        toolbar={
          <>
            <input
              ref={importInputRef}
              type="file"
              accept=".xlsx,.csv,.tsv"
              style={{ display: "none" }}
              data-testid="sheets-import-input"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void handleImportSheet(file);
              }}
            />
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
              data-testid="sheets-import"
              disabled={importing}
              title="从本地导入 Excel (.xlsx) 或 CSV / TSV"
              onClick={() => importInputRef.current?.click()}
            >
              {importing ? "导入中…" : "📥 导入"}
            </button>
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
            label: "新建空白表格",
            hint: "一键进入工作表",
            testId: "sheets-card-new",
            disabled: creating !== null,
            onClick: () => void createFromTemplate(TEMPLATES[0]),
          },
          {
            id: "template",
            icon: "🧩",
            label: "从模板新建",
            hint: `${TEMPLATES.length - 1} 套行业模板`,
            testId: "sheets-card-template",
            onClick: () => setTemplateOpen(true),
          },
          {
            id: "import",
            icon: "📥",
            label: "导入 Excel / CSV",
            hint: "保留样式、合并与公式",
            testId: "sheets-card-import",
            disabled: importing,
            onClick: () => importInputRef.current?.click(),
          },
          {
            id: "starred",
            icon: "⭐",
            label: "我的收藏",
            hint: "星标过的表格",
            testId: "sheets-card-starred",
            onClick: () => setTab("starred"),
          },
        ]}
        sidebar={
          <OfficeFolderSidebar
            folders={folders}
            activeFolderId={folderId}
            allLabel="全部表格"
            onSelectFolder={setFolderId}
            onFoldersChange={setFolders}
            onAfterDelete={() => void load()}
            notify={notify}
          />
        }
      >
        <OfficeHomeSection
          lead={
            <div className="office-toolbar" role="tablist" aria-label="表格分类">
              {TABS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === entry.id}
                  className={`office-chip ${tab === entry.id ? "active" : ""}`}
                  onClick={() => setTab(entry.id)}
                >
                  {entry.label}
                </button>
              ))}
            </div>
          }
          extra={appliedQuery ? `搜索「${appliedQuery}」` : `${displayedItems.length} 个`}
        >
          {loading ? (
            <div className="office-loading" role="status">
              <span className="office-spinner" aria-hidden />
              正在加载表格…
            </div>
          ) : displayedItems.length === 0 ? (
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
                  : "从空白表、行业模板或本地 Excel/CSV 导入开始，也可以让 Heron Agent 帮你建表。"
              }
              action={
                tab !== "trash" && !appliedQuery ? (
                  <button type="button" className="office-btn primary" onClick={() => setTemplateOpen(true)}>
                    ＋ 新建第一张表格
                  </button>
                ) : undefined
              }
            />
          ) : (
            <OfficeHomeTable columns={["标题", "文件夹", "修改时间", ""]}>
              {displayedItems.map((item) => (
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
                          📁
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
                          onClick={() => setDeleteTarget(item)}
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
          <div className="office-modal sh-template-modal" style={{ maxWidth: 740, width: "92vw" }} onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>新建表格</strong>
              <span className="office-hint">共 {TEMPLATES.length - 1} 套精选带公式行业模板，也可从空白表开始</span>
              <button type="button" className="office-btn ghost icon" onClick={() => setTemplateOpen(false)} aria-label="关闭">
                ✕
              </button>
            </div>
            <div className="office-modal-body" style={{ maxHeight: "68vh", overflowY: "auto" }}>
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
              <span className="office-hint">新建后可直接编辑；公式与数据改动自动保存。</span>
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
                  {folderTree.flat.map((node) => (
                    <option key={node.folder.id} value={node.folder.id}>
                      {node.pathLabel}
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

      {deleteTarget && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="彻底删除表格"
          onClick={() => setDeleteTarget(null)}
        >
          <div className="office-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>彻底删除「{deleteTarget.title}」？</strong>
              <button type="button" className="office-btn ghost icon" aria-label="关闭" onClick={() => setDeleteTarget(null)}>
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <p className="office-hint">彻底删除后无法恢复，历史版本与单元格批注也会一并移除。</p>
            </div>
            <div className="office-modal-foot">
              <button type="button" className="office-btn" onClick={() => setDeleteTarget(null)}>
                取消
              </button>
              <button
                type="button"
                className="office-btn danger"
                onClick={() => {
                  const target = deleteTarget;
                  setDeleteTarget(null);
                  void runItemAction(target, () => deleteSheetItemForever(target.id, target.revision), "已彻底删除");
                }}
              >
                彻底删除
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
